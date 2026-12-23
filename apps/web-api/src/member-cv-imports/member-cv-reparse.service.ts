import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { MemberCvImportStatus, Prisma } from '@prisma/client';
import type {
  CvReparseDryRunResponse,
  CvReparseRequest,
  CvReparseResponse,
  CvReparseRunResponse,
} from 'libs/contracts/src/schema/member-cv-reparse';
import { logInfo } from '../candidate-ai-summaries/summary-log';
import { MembersService } from '../members/members.service';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import {
  CV_PARSE_MAX_CALLS,
  CV_REPARSE_CLAIM_IN_USE_MS,
  CV_REPARSE_COST_ASSUMPTION,
  CV_REPARSE_COST_PER_CALL_USD,
  CV_REPARSE_END_MS,
  CV_REPARSE_FILE_CHECKS_AT_ONCE,
  CV_REPARSE_LAST_CALL_START_MS,
  CV_REPARSE_LAST_CV_START_MS,
  CV_REPARSE_MAX_ERRORS_IN_A_ROW,
  CV_REPARSE_PAUSE_MS,
  CV_REPARSE_STORAGE_TIMEOUT_MS,
} from './member-cv-imports.constants';
import { MemberCvImportsService, withDeadline } from './member-cv-imports.service';

/** Not `UNREADABLE_PDF`: such a file has no text, whoever reads it. */
const REREAD_WHERE: Prisma.MemberCvImportWhereInput = {
  OR: [
    { status: MemberCvImportStatus.NOTHING_FOUND },
    { status: MemberCvImportStatus.FAILED, errorCode: 'PARSE_FAILED' },
  ],
};

const ROW_SELECT = {
  uid: true,
  memberUid: true,
  status: true,
  s3Bucket: true,
  s3Key: true,
  reparsedAt: true,
  member: { select: { deletedAt: true, accessLevel: true, memberApproval: { select: { state: true } } } },
};

type Row = Prisma.MemberCvImportGetPayload<{ select: typeof ROW_SELECT }>;

/** Reads stored CVs again whose import gave nothing or failed (LAB-3784). Nothing is written to a profile. */
@Injectable()
export class MemberCvReparseService {
  private readonly logger = new Logger(MemberCvReparseService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly awsService: AwsService,
    private readonly membersService: MembersService,
    private readonly cvImports: MemberCvImportsService
  ) {}

  /** The admin rule of the member CV routes. Everybody else gets 403, also a session without a member. */
  async assertDirectoryAdmin(email: string | undefined): Promise<string> {
    const requestor = email ? await this.membersService.findMemberByEmail(email) : null;
    if (!requestor?.isDirectoryAdmin) {
      throw new ForbiddenException('Only a Directory Admin can read stored CVs again');
    }
    return requestor.uid;
  }

  async run(request: CvReparseRequest, adminUid: string, requestStart: number): Promise<CvReparseResponse> {
    const scope = Array.isArray(request.memberUids) ? { memberUid: { in: request.memberUids } } : {};
    if (request.dryRun) return this.dryRun(scope, requestStart);

    if (request.retryClaimed) await this.releaseOldClaims(scope);
    const response = await this.readBatch(scope, request.batchSize, requestStart);
    const { done, remaining, stoppedBy, results } = response;
    const line = { adminUid, read: results.length, done, remaining, stoppedBy, ms: Date.now() - requestStart };
    logInfo(this.logger, `cv reparse: ${JSON.stringify(line)}`);
    return response;
  }

  private async dryRun(scope: Prisma.MemberCvImportWhereInput, requestStart: number): Promise<CvReparseDryRunResponse> {
    const rows = await this.rows(scope);
    const live = rows.filter((row) => !isDeleted(row) && !isRejected(row));
    const claimed = live.filter((row) => row.reparsedAt);
    const unclaimed = live.filter((row) => !row.reparsedAt);
    const files = await this.checkFiles(unclaimed, requestStart);
    const toRead = unclaimed.filter((row) => files.get(row.uid) !== false);
    const calls = { min: toRead.length, max: toRead.length * CV_PARSE_MAX_CALLS };
    const cost = (count: number) => Number((count * CV_REPARSE_COST_PER_CALL_USD).toFixed(3));

    return {
      dryRun: true,
      toRead: {
        total: toRead.length,
        nothingFound: toRead.filter((row) => row.status === MemberCvImportStatus.NOTHING_FOUND).length,
        parseFailed: toRead.filter((row) => row.status === MemberCvImportStatus.FAILED).length,
        memberUids: toRead.map((row) => row.memberUid),
      },
      skipped: {
        deletedMember: rows.filter(isDeleted).length,
        rejectedMember: rows.filter((row) => !isDeleted(row) && isRejected(row)).length,
        fileMissing: unclaimed.length - toRead.length,
      },
      fileNotChecked: toRead.filter((row) => !files.has(row.uid)).length,
      alreadyReread: { total: claimed.length, memberUids: claimed.map((row) => row.memberUid) },
      estimate: {
        modelCalls: calls,
        costUsd: { min: cost(calls.min), max: cost(calls.max) },
        assumption: CV_REPARSE_COST_ASSUMPTION,
      },
    };
  }

  /** One CV after another. Each result is saved at once, so nothing is lost when the request is cut off. */
  private async readBatch(
    scope: Prisma.MemberCvImportWhereInput,
    batchSize: number,
    requestStart: number
  ): Promise<CvReparseRunResponse> {
    const clock = {
      lastCallStart: requestStart + CV_REPARSE_LAST_CALL_START_MS,
      end: requestStart + CV_REPARSE_END_MS,
      needsSecondRead: true,
    };
    const results: CvReparseRunResponse['results'] = [];
    let stoppedBy: CvReparseRunResponse['stoppedBy'] = null;
    let errorsInARow = 0;

    for (const row of await this.waiting(scope)) {
      if (results.length >= batchSize) break;
      if (errorsInARow >= CV_REPARSE_MAX_ERRORS_IN_A_ROW) {
        stoppedBy = 'ERRORS';
        break;
      }
      if (results.length > 0) await new Promise((resolve) => setTimeout(resolve, CV_REPARSE_PAUSE_MS));
      if (Date.now() - requestStart > CV_REPARSE_LAST_CV_START_MS) {
        stoppedBy = 'TIME';
        break;
      }
      const newStatus = await this.cvImports.readStoredCv(row, clock);
      if (!newStatus) continue;
      results.push({ memberUid: row.memberUid, oldStatus: row.status, newStatus });
      errorsInARow = newStatus === 'TRY_AGAIN' ? errorsInARow + 1 : 0;
    }

    return {
      dryRun: false,
      done: results.filter(({ newStatus }) => newStatus !== 'TRY_AGAIN').length,
      remaining: (await this.waiting(scope)).length,
      stoppedBy,
      results,
    };
  }

  /** A claim that a restart left behind, or a CV that is to be read once more. */
  private async releaseOldClaims(scope: Prisma.MemberCvImportWhereInput): Promise<void> {
    await this.prisma.memberCvImport.updateMany({
      where: { AND: [scope, REREAD_WHERE], reparsedAt: { lt: new Date(Date.now() - CV_REPARSE_CLAIM_IN_USE_MS) } },
      data: { reparsedAt: null },
    });
  }

  private async waiting(scope: Prisma.MemberCvImportWhereInput): Promise<Row[]> {
    const rows = await this.rows(scope);
    return rows.filter((row) => !row.reparsedAt && !isDeleted(row) && !isRejected(row));
  }

  /**
   * The oldest change first. Giving a claim back changes `updatedAt`, so a CV that ended in an error goes to the end
   * and does not keep the others waiting.
   */
  private rows(scope: Prisma.MemberCvImportWhereInput): Promise<Row[]> {
    return this.prisma.memberCvImport.findMany({
      where: { AND: [scope, REREAD_WHERE] },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      select: ROW_SELECT,
    });
  }

  /** By import uid, whether the file exists. A CV without an entry was not checked: no time, or a storage error. */
  private async checkFiles(rows: Row[], requestStart: number): Promise<Map<string, boolean>> {
    const files = new Map<string, boolean>();
    for (let i = 0; i < rows.length; i += CV_REPARSE_FILE_CHECKS_AT_ONCE) {
      if (Date.now() - requestStart > CV_REPARSE_LAST_CALL_START_MS) break;
      await Promise.all(
        rows.slice(i, i + CV_REPARSE_FILE_CHECKS_AT_ONCE).map(async (row) => {
          try {
            const check = this.awsService.checkObjectExists(row.s3Bucket, row.s3Key);
            files.set(row.uid, await withDeadline(check, CV_REPARSE_STORAGE_TIMEOUT_MS));
          } catch {
            // Counted in `fileNotChecked`.
          }
        })
      );
    }
    return files;
  }
}

function isDeleted({ member }: Row): boolean {
  return Boolean(member.deletedAt);
}

/** Rejection is kept in two places: the old access level and the approval. */
function isRejected({ member }: Row): boolean {
  return member.accessLevel === 'Rejected' || member.memberApproval?.state === 'REJECTED';
}
