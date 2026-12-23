import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MemberCvImportStatus, Prisma } from '@prisma/client';
import { generateObject } from 'ai';
import { randomUUID } from 'crypto';
import { ZodError } from 'zod';
import type { CvReparseResult } from 'libs/contracts/src/schema/member-cv-reparse';
import {
  ApplyMemberCvImport,
  ApplyMemberCvImportResponseSchema,
  ApplyMemberCvImportSchema,
  ParsedCvExperience,
  ParsedCvProfile,
} from 'libs/contracts/src/schema/member-cv-import';
import { AwsService } from '../utils/aws/aws.service';
import { CacheService } from '../utils/cache/cache.service';
import { AiProviderService } from '../shared/ai-provider.service';
import { PrismaService } from '../shared/prisma.service';
import { LocationTransferService } from '../utils/location-transfer/location-transfer.service';
import { MembersService } from '../members/members.service';
import { candidateSummarySourceChanged } from '../candidate-ai-summaries/candidate-ai-summaries.events';
import { logInfo } from '../candidate-ai-summaries/summary-log';
import { CandidatePoolService } from '../candidate-pool/candidate-pool.service';
import {
  CV_IMPORT_MAX_TEXT_CHARS,
  CV_IMPORT_S3_PREFIX,
  CV_PARSE_API_RETRY_DELAYS_MS,
  CV_PARSE_CALL_TIMEOUT_MS,
  CV_PARSE_LAST_CALL_START_MS,
  CV_PARSE_MAX_CALLS,
  CV_PARSE_READABLE_MIN_LETTERS,
  CV_PREVIEW_URL_TTL_SECONDS,
  CV_REPARSE_STORAGE_TIMEOUT_MS,
  MEMBER_CV_PARSE_AI_PROVIDER_ENV,
  YEAR_MONTH_REGEX,
} from './member-cv-imports.constants';
import { CV_PARSE_SECOND_READ_PROMPT, CV_PARSE_SYSTEM_PROMPT, CvParseLlmProfileSchema } from './member-cv-parse.schema';
import { errorCode, safeErrorDetails, withFinishReason } from './member-cv-parse-log';
import { assertPdfFile, extractPdfText } from './member-cv-pdf.util';

type MulterFile = {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
};

export type MemberCvFile = {
  fileName: string;
  size?: number;
  uploadedAt: string;
  url?: string;
};

/** `api-retry` tries the read before it once more, whichever read that was. */
type CvCallKind = 'first-read' | 'second-read' | 'api-retry';

type CvReadLog = {
  memberUid: string;
  importUid: string;
  textLength: number | null;
  /** The number of the model call in this import; 0 when the model was not asked. */
  attempt: number;
  kind?: CvCallKind;
  outcome: 'JOBS_FOUND' | 'NO_JOBS' | 'INVALID_ANSWER' | 'MODEL_ERROR' | 'UNREADABLE_PDF' | 'PDF_ERROR';
  start: number;
  model?: string;
  jobsFound?: number;
  jobsKept?: number;
  skills?: number;
  finishReason?: string;
  error?: unknown;
};

/** The times, in ms since the epoch, after which no model call starts and at which an open one is stopped. */
export type CvParseClock = {
  lastCallStart: number;
  end: number;
  /** When there is no time left for a second read that is needed, the first one is no result but an error. */
  needsSecondRead?: boolean;
};

class CvReadCutShortError extends Error {
  readonly name = 'CvReadCutShortError';
  readonly code = 'NO_TIME_FOR_SECOND_READ';
}

export type StoredCvRow = {
  memberUid: string;
  uid: string;
  status: MemberCvImportStatus;
  s3Bucket: string;
  s3Key: string;
};

@Injectable()
export class MemberCvImportsService {
  private readonly logger = new Logger(MemberCvImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly awsService: AwsService,
    private readonly aiProvider: AiProviderService,
    private readonly membersService: MembersService,
    private readonly locationTransferService: LocationTransferService,
    private readonly cacheService: CacheService,
    private readonly candidatePoolService: CandidatePoolService,
    private readonly eventEmitter: EventEmitter2
  ) {}

  async upload(memberUid: string, file: MulterFile, requestorEmail: string) {
    await this.assertCanManage(memberUid, requestorEmail);
    await this.assertMemberExists(memberUid);
    assertPdfFile(file);

    const bucket = process.env.AWS_S3_UPLOAD_BUCKET_NAME || process.env.AWS_S3_BUCKET_NAME;
    if (!bucket) {
      throw new BadRequestException('File storage is not configured');
    }

    const importUid = randomUUID();
    const s3Key = `${CV_IMPORT_S3_PREFIX}/${importUid}.pdf`;
    const originalFilename = file.originalname || 'cv.pdf';
    const uploadedAt = new Date();
    const fileSizeBytes = file.size;

    await this.awsService.uploadFileToS3({ buffer: file.buffer, mimetype: 'application/pdf' }, bucket, s3Key);

    const existing = await this.prisma.memberCvImport.findUnique({ where: { memberUid } });
    if (existing) {
      await this.replaceCv(memberUid, (tx) =>
        tx.memberCvImport.update({
          where: { memberUid },
          data: {
            uid: importUid,
            status: MemberCvImportStatus.PROCESSING,
            originalFilename,
            s3Bucket: bucket,
            s3Key,
            fileSizeBytes,
            uploadedAt,
            payload: Prisma.DbNull,
            errorCode: null,
            errorMessage: null,
            reparsedAt: null,
          },
        })
      );
      if (existing.s3Key && existing.s3Key !== s3Key) {
        await this.awsService.deleteObjectFromS3(existing.s3Bucket, existing.s3Key).catch((error) => {
          this.logger.error(`Failed to delete previous CV object ${existing.s3Key}: ${error}`);
        });
      }
    } else {
      await this.replaceCv(memberUid, (tx) =>
        tx.memberCvImport.create({
          data: {
            uid: importUid,
            memberUid,
            status: MemberCvImportStatus.PROCESSING,
            originalFilename,
            s3Bucket: bucket,
            s3Key,
            fileSizeBytes,
            uploadedAt,
          },
        })
      );
    }

    void this.runParse(memberUid, importUid, file.buffer).catch((error) => {
      this.logger.error(`CV parse failed for ${importUid}: ${error}`);
    });

    return { uid: importUid, status: MemberCvImportStatus.PROCESSING };
  }

  async getLatest(memberUid: string, requestorEmail: string) {
    await this.assertCanView(memberUid, requestorEmail);
    const row = await this.prisma.memberCvImport.findUnique({ where: { memberUid } });
    if (!row) {
      throw new NotFoundException('No CV import found for this member');
    }

    const response: {
      uid: string;
      status: MemberCvImportStatus;
      originalFilename: string;
      file?: MemberCvFile;
      payload?: ParsedCvProfile;
      error?: { code: string; message: string };
    } = {
      uid: row.uid,
      status: row.status,
      originalFilename: row.originalFilename,
    };

    if (row.uploadedAt) {
      response.file = {
        fileName: row.originalFilename,
        uploadedAt: row.uploadedAt.toISOString(),
      };
      if (row.fileSizeBytes != null) {
        response.file.size = row.fileSizeBytes;
      }
      try {
        response.file.url = await this.awsService.getSignedGetUrl(row.s3Bucket, row.s3Key, CV_PREVIEW_URL_TTL_SECONDS, {
          disposition: 'inline',
          filename: row.originalFilename,
          contentType: 'application/pdf',
        });
      } catch (error) {
        this.logger.error(`Failed to sign CV preview URL for ${row.uid}: ${error}`);
      }
    }

    if (row.status === MemberCvImportStatus.SUCCEEDED && row.payload) {
      response.payload = row.payload as ParsedCvProfile;
    }
    if (row.status === MemberCvImportStatus.FAILED) {
      response.error = {
        code: row.errorCode || 'PARSE_FAILED',
        message: row.errorMessage || 'Failed to parse the CV',
      };
    }

    return response;
  }

  async remove(memberUid: string, requestorEmail: string) {
    await this.assertCanManage(memberUid, requestorEmail);
    const row = await this.prisma.memberCvImport.findUnique({ where: { memberUid } });
    if (!row) {
      throw new NotFoundException('No CV import found for this member');
    }

    await this.replaceCv(memberUid, (tx) => tx.memberCvImport.delete({ where: { memberUid } }));
    candidateSummarySourceChanged(this.eventEmitter, { memberUid, immediate: true });
    await this.awsService.deleteObjectFromS3(row.s3Bucket, row.s3Key).catch((error) => {
      this.logger.error(`Failed to delete CV object ${row.s3Key}: ${error}`);
    });
  }

  async getCurrentCv(memberUid: string): Promise<(MemberCvFile & { s3Bucket: string; s3Key: string }) | null> {
    const row = await this.prisma.memberCvImport.findUnique({ where: { memberUid } });
    if (!row || !row.uploadedAt) {
      return null;
    }
    const file: MemberCvFile & { s3Bucket: string; s3Key: string } = {
      fileName: row.originalFilename,
      uploadedAt: row.uploadedAt.toISOString(),
      s3Bucket: row.s3Bucket,
      s3Key: row.s3Key,
    };
    if (row.fileSizeBytes != null) {
      file.size = row.fileSizeBytes;
    }
    return file;
  }

  async getSignedPreviewUrl(memberUid: string): Promise<string | null> {
    const row = await this.prisma.memberCvImport.findUnique({ where: { memberUid } });
    if (!row || !row.uploadedAt) {
      return null;
    }
    return this.awsService.getSignedGetUrl(row.s3Bucket, row.s3Key, CV_PREVIEW_URL_TTL_SECONDS, {
      disposition: 'inline',
      filename: row.originalFilename,
      contentType: 'application/pdf',
    });
  }

  /**
   * Signed links for several members at once, for callers rendering a page of
   * people: one query instead of one per member. Members without an uploaded
   * CV are simply absent from the map.
   */
  async getSignedPreviewUrls(memberUids: string[]): Promise<Map<string, string>> {
    if (memberUids.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.memberCvImport.findMany({
      where: { memberUid: { in: memberUids }, uploadedAt: { not: null } },
    });
    const urls = new Map<string, string>();
    for (const row of rows) {
      urls.set(
        row.memberUid,
        await this.awsService.getSignedGetUrl(row.s3Bucket, row.s3Key, CV_PREVIEW_URL_TTL_SECONDS, {
          disposition: 'inline',
          filename: row.originalFilename,
          contentType: 'application/pdf',
        })
      );
    }
    return urls;
  }

  /**
   * What a CV card prints, for several members at once, with no signed link.
   *
   * Separate from `getSignedPreviewUrls` because signing is the expensive half:
   * a list that names the file and fetches the bytes only when a reader asks for
   * one would otherwise mint a URL per row and throw all of them away. Members
   * without an uploaded CV are simply absent from the map.
   */
  async getStoredCvFiles(
    memberUids: string[]
  ): Promise<Map<string, { fileName: string; size?: number; uploadedAt: string }>> {
    const files = new Map<string, { fileName: string; size?: number; uploadedAt: string }>();
    if (memberUids.length === 0) {
      return files;
    }
    const rows = await this.prisma.memberCvImport.findMany({
      where: { memberUid: { in: memberUids }, uploadedAt: { not: null } },
      select: { memberUid: true, originalFilename: true, fileSizeBytes: true, uploadedAt: true },
    });
    for (const row of rows) {
      files.set(row.memberUid, {
        fileName: row.originalFilename,
        ...(row.fileSizeBytes != null ? { size: row.fileSizeBytes } : {}),
        // Narrowed by the `uploadedAt: { not: null }` filter above.
        uploadedAt: (row.uploadedAt as Date).toISOString(),
      });
    }
    return files;
  }

  async apply(memberUid: string, body: unknown, requestorEmail: string) {
    await this.assertCanManage(memberUid, requestorEmail);
    const selection = this.parseApplyBody(body);

    const row = await this.prisma.memberCvImport.findUnique({ where: { memberUid } });
    if (!row) {
      throw new NotFoundException('No CV import found for this member');
    }
    if (row.status !== MemberCvImportStatus.SUCCEEDED) {
      throw new ConflictException('Latest CV parse has not succeeded');
    }
    if (row.uid !== selection.importUid) {
      throw new ConflictException('Import is stale; fetch the latest parse and review again');
    }

    const member = await this.prisma.member.findUnique({
      where: { uid: memberUid },
      select: {
        role: true,
        locationUid: true,
        customSkills: true,
        skills: { select: { uid: true, title: true } },
      },
    });
    if (!member) {
      throw new NotFoundException('Member not found');
    }

    const shouldFillRole = !member.role?.trim() && !!selection.role.trim();
    const shouldFillLocation = !member.locationUid && !!selection.location.trim();
    const skillsAdded: string[] = [];
    let locationApplied = false;
    const experiencesToCreate = selection.experiences.filter(
      (experience) =>
        experience.title.trim() && experience.company.trim() && YEAR_MONTH_REGEX.test(experience.startDate)
    );

    await this.prisma.$transaction(async (tx) => {
      const skillUnion = await this.unionSkills(
        tx,
        member.skills ?? [],
        member.customSkills ?? [],
        selection.skills ?? []
      );
      skillsAdded.push(...skillUnion.addedTitles, ...skillUnion.customSkillsToAdd);

      const memberUpdate: Prisma.MemberUpdateInput = {};
      if (shouldFillRole) {
        memberUpdate.role = selection.role.trim();
      }
      if (skillUnion.connect.length > 0) {
        memberUpdate.skills = { connect: skillUnion.connect };
      }
      if (skillUnion.customSkillsToAdd.length > 0) {
        memberUpdate.customSkills = {
          set: [...(member.customSkills ?? []), ...skillUnion.customSkillsToAdd],
        };
      }
      if (shouldFillLocation) {
        const locationUid = await this.resolveLocationUid(tx, selection.location.trim());
        if (locationUid) {
          memberUpdate.location = { connect: { uid: locationUid } };
          locationApplied = true;
        }
      }

      if (Object.keys(memberUpdate).length > 0) {
        await tx.member.update({ where: { uid: memberUid }, data: memberUpdate });
      }

      for (const experience of experiencesToCreate) {
        await tx.memberExperience.create({
          data: {
            title: experience.title.trim(),
            company: experience.company.trim(),
            location: experience.location.trim() || null,
            description: experience.description || null,
            startDate: yearMonthToDate(experience.startDate),
            endDate: experience.isCurrent ? null : experience.endDate ? yearMonthToDate(experience.endDate) : null,
            isCurrent: experience.isCurrent,
            isModifiedByUser: true,
            userUpdatedAt: new Date(),
            member: { connect: { uid: memberUid } },
          },
        });
      }
    });

    await this.cacheService.reset({ service: 'members' });

    const updated = await this.prisma.member.findUnique({
      where: { uid: memberUid },
      select: { role: true },
    });

    return ApplyMemberCvImportResponseSchema.parse({
      uid: memberUid,
      role: updated?.role ?? null,
      locationApplied,
      skillsAdded,
      experiencesAdded: experiencesToCreate.length,
    });
  }

  async runParse(memberUid: string, importUid: string, buffer: Buffer): Promise<void> {
    const parseStart = Date.now();
    try {
      const text = await this.readPdf(memberUid, importUid, buffer);
      if (!text) {
        await this.finishIfCurrent(memberUid, importUid, {
          status: MemberCvImportStatus.FAILED,
          errorCode: 'UNREADABLE_PDF',
          errorMessage: 'The PDF has no extractable text',
        });
        return;
      }

      const payload = await this.readProfile(memberUid, importUid, text, {
        lastCallStart: parseStart + CV_PARSE_LAST_CALL_START_MS,
        end: Infinity,
      });
      if (payload.experiences.length === 0) {
        await this.finishIfCurrent(memberUid, importUid, {
          status: MemberCvImportStatus.NOTHING_FOUND,
          payload: Prisma.DbNull,
        });
        return;
      }

      await this.finishIfCurrent(memberUid, importUid, {
        status: MemberCvImportStatus.SUCCEEDED,
        payload: payload as unknown as Prisma.InputJsonValue,
      });
    } catch (error) {
      this.logger.error(`CV parse error for ${importUid}: ${JSON.stringify(safeErrorDetails(error))}`);
      await this.finishIfCurrent(memberUid, importUid, {
        status: MemberCvImportStatus.FAILED,
        errorCode: 'PARSE_FAILED',
        errorMessage: 'Failed to parse the CV',
      });
    }
  }

  /**
   * Reads a stored CV again (LAB-3784), and gives the status it has then. The status changes only with the answer of
   * the model: no `PROCESSING` meanwhile, and an error keeps the old one. `null`: another request has taken this CV.
   *
   * An API or storage error, or no time for a second read, gives the claim back, so that a later request reads the CV
   * again. The claim stays when a new read would end the same way: a missing or broken file, or answers that do not
   * match the schema.
   */
  async readStoredCv(row: StoredCvRow, clock: CvParseClock): Promise<CvReparseResult | null> {
    const { memberUid, uid: importUid } = row;
    const claimedAt = new Date();
    const { count } = await this.prisma.memberCvImport.updateMany({
      where: { uid: importUid, reparsedAt: null },
      data: { reparsedAt: claimedAt },
    });
    if (count === 0) return null;

    try {
      const buffer = await withDeadline(
        this.awsService.getObjectBuffer(row.s3Bucket, row.s3Key),
        CV_REPARSE_STORAGE_TIMEOUT_MS
      );
      if (!buffer) return 'FILE_MISSING';
      const text = await this.readPdf(memberUid, importUid, buffer).catch(() => '');
      if (!text) return row.status;
      if (Date.now() > clock.lastCallStart) return this.releaseClaim(row, claimedAt);

      const payload = await this.readProfile(memberUid, importUid, text, clock);
      const hasJobs = payload.experiences.length > 0;
      const status = hasJobs ? MemberCvImportStatus.SUCCEEDED : MemberCvImportStatus.NOTHING_FOUND;
      const saved = await this.finishIfCurrent(memberUid, importUid, {
        status,
        payload: hasJobs ? (payload as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        errorCode: null,
        errorMessage: null,
      });
      return saved ? status : 'CHANGED_BY_MEMBER';
    } catch (error) {
      if (isInvalidAnswerError(error)) return row.status;
      this.logger.error(`CV re-read error for ${importUid}: ${JSON.stringify(safeErrorDetails(error))}`);
      return this.releaseClaim(row, claimedAt);
    }
  }

  private async releaseClaim(row: StoredCvRow, claimedAt: Date): Promise<CvReparseResult> {
    const { count } = await this.prisma.memberCvImport.updateMany({
      where: { memberUid: row.memberUid, uid: row.uid, reparsedAt: claimedAt },
      data: { reparsedAt: null },
    });
    return count > 0 ? 'TRY_AGAIN' : 'CHANGED_BY_MEMBER';
  }

  private async readPdf(memberUid: string, importUid: string, buffer: Buffer): Promise<string> {
    const start = Date.now();
    try {
      const text = await extractPdfText(buffer);
      if (!text) {
        this.logRead({ memberUid, importUid, textLength: 0, attempt: 0, outcome: 'UNREADABLE_PDF', start });
      }
      return text;
    } catch (error) {
      this.logRead({ memberUid, importUid, textLength: null, attempt: 0, outcome: 'PDF_ERROR', start, error });
      throw error;
    }
  }

  /**
   * Reads the CV with the model (LAB-3782). It is read a second time when a readable CV gave no complete job, or when
   * the answer did not match the schema (such as no list of jobs). An API error that may pass does not use up a read:
   * the same read is tried again after each of `CV_PARSE_API_RETRY_DELAYS_MS`. The last call decides: an error there is
   * a failed parse, not a CV without jobs. `CV_PARSE_MAX_CALLS` and the clock come before all this.
   */
  private async readProfile(
    memberUid: string,
    importUid: string,
    text: string,
    clock: CvParseClock
  ): Promise<ParsedCvProfile> {
    const prompt = `Extract the profile from this CV text:\n\n${text.slice(0, CV_IMPORT_MAX_TEXT_CHARS)}`;
    const model = this.aiProvider.getModelName(MEMBER_CV_PARSE_AI_PROVIDER_ENV);
    let system = CV_PARSE_SYSTEM_PROMPT;
    let kind: CvCallKind = 'first-read';
    let isSecondRead = false;
    let apiRetries = 0;

    for (let attempt = 1; ; attempt++) {
      const start = Date.now();
      const line = { memberUid, importUid, textLength: text.length, model, attempt, kind, start };
      const canCallAgain = (waitMs = 0) => attempt < CV_PARSE_MAX_CALLS && Date.now() + waitMs <= clock.lastCallStart;
      let finishReason: string | undefined;
      try {
        const { object, finishReason: reason } = await withTimeLimit(clock.end, (abortSignal) =>
          generateObject({
            model: withFinishReason(
              this.aiProvider.getResponsesModel(MEMBER_CV_PARSE_AI_PROVIDER_ENV, { useSearchGrounding: false }),
              (ended) => (finishReason = ended)
            ),
            schema: CvParseLlmProfileSchema,
            system,
            prompt,
            temperature: 0,
            // The retries are made here, where they are counted, logged and stopped in time.
            maxRetries: 0,
            abortSignal,
          })
        );
        const payload = normalizeParsedProfile(object);
        const hasJobs = payload.experiences.length > 0;
        this.logRead({
          ...line,
          outcome: hasJobs ? 'JOBS_FOUND' : 'NO_JOBS',
          jobsFound: object.experiences.length,
          jobsKept: payload.experiences.length,
          skills: payload.skills.length,
          finishReason: reason,
        });
        if (hasJobs || isSecondRead || !isReadable(text)) return payload;
        if (!canCallAgain()) {
          if (clock.needsSecondRead) throw new CvReadCutShortError();
          return payload;
        }
      } catch (error) {
        if (error instanceof CvReadCutShortError) throw error;
        const isInvalidAnswer = isInvalidAnswerError(error);
        this.logRead({ ...line, outcome: isInvalidAnswer ? 'INVALID_ANSWER' : 'MODEL_ERROR', finishReason, error });
        if (!isInvalidAnswer) {
          const hasRetry = apiRetries < CV_PARSE_API_RETRY_DELAYS_MS.length;
          const waitMs = CV_PARSE_API_RETRY_DELAYS_MS[apiRetries];
          if (!hasRetry || !isPassingApiError(error) || !canCallAgain(waitMs)) throw error;
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          apiRetries++;
          kind = 'api-retry';
          continue;
        }
        if (isSecondRead) throw error;
        if (!canCallAgain()) throw clock.needsSecondRead ? new CvReadCutShortError() : error;
      }
      isSecondRead = true;
      kind = 'second-read';
      apiRetries = 0;
      system = `${CV_PARSE_SYSTEM_PROMPT}\n\n${CV_PARSE_SECOND_READ_PROMPT}`;
    }
  }

  /** One line per model call. Counts, ids and codes only: never text of the CV, of the model or of an error message. */
  private logRead({ start, error, ...read }: CvReadLog): void {
    const line = {
      memberUid: read.memberUid,
      importUid: read.importUid,
      textLength: read.textLength,
      model: read.model ?? null,
      attempt: read.attempt,
      kind: read.kind ?? null,
      outcome: read.outcome,
      jobsFound: read.jobsFound ?? null,
      jobsKept: read.jobsKept ?? null,
      skills: read.skills ?? null,
      finishReason: read.finishReason ?? null,
      ms: Date.now() - start,
      ...(error === undefined ? {} : safeErrorDetails(error)),
    };
    logInfo(this.logger, `cv parse: ${JSON.stringify(line)}`);
  }

  /**
   * Changes the stored CV and deletes the AI summary in one transaction (LAB-3740): a summary of a CV must not stay
   * when the CV is replaced or removed, whether the summaries are on or off.
   */
  private async replaceCv(
    memberUid: string,
    change: (tx: Prisma.TransactionClient) => Promise<unknown>
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await change(tx);
      await tx.memberAiSummary.deleteMany({ where: { memberUid } });
    });
  }

  private async finishIfCurrent(
    memberUid: string,
    importUid: string,
    data: Prisma.MemberCvImportUpdateInput
  ): Promise<boolean> {
    const { count } = await this.prisma.memberCvImport.updateMany({
      where: { memberUid, uid: importUid },
      data,
    });
    // Also after a failed parse: the bio is the source then.
    if (count > 0) candidateSummarySourceChanged(this.eventEmitter, { memberUid, immediate: true });
    return count > 0;
  }

  private async assertCanManage(memberUid: string, requestorEmail: string) {
    const requestor = await this.membersService.findMemberByEmail(requestorEmail);
    if (!requestor) {
      throw new NotFoundException(`Requestor not found for ${requestorEmail}`);
    }
    if (memberUid !== requestor.uid && !requestor.isDirectoryAdmin) {
      throw new ForbiddenException(`Member isn't authorized to update the member`);
    }
    return requestor;
  }

  /**
   * Reading is wider than managing: a team lead also sees the CV of a member
   * who applied to one of their team's job openings, since that is the CV the
   * application was made with.
   */
  private async assertCanView(memberUid: string, requestorEmail: string) {
    const requestor = await this.membersService.findMemberByEmail(requestorEmail);
    if (!requestor) {
      throw new NotFoundException(`Requestor not found for ${requestorEmail}`);
    }
    if (memberUid === requestor.uid || requestor.isDirectoryAdmin) {
      return requestor;
    }

    const leadingTeams: string[] = requestor.leadingTeams ?? [];
    const application =
      leadingTeams.length > 0
        ? await this.prisma.jobApplication.findFirst({
            where: { memberUid, jobOpening: { teamUid: { in: leadingTeams } } },
            select: { uid: true },
          })
        : null;
    if (application) {
      return requestor;
    }
    if (await this.candidatePoolService.canViewAspirantCv(requestor.uid, memberUid)) {
      return requestor;
    }
    throw new ForbiddenException(`Member isn't authorized to view the CV`);
  }

  private async assertMemberExists(memberUid: string) {
    const member = await this.prisma.member.findUnique({ where: { uid: memberUid }, select: { uid: true } });
    if (!member) {
      throw new NotFoundException('Member not found');
    }
  }

  private parseApplyBody(body: unknown): ApplyMemberCvImport {
    try {
      return ApplyMemberCvImportSchema.parse(body);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new BadRequestException(error.issues.map((issue) => issue.message).join('; '));
      }
      throw error;
    }
  }

  private async unionSkills(
    tx: Prisma.TransactionClient,
    existing: Array<{ uid: string; title: string }> = [],
    existingCustomSkills: string[] = [],
    titles: string[] = []
  ): Promise<{ connect: Array<{ uid: string }>; addedTitles: string[]; customSkillsToAdd: string[] }> {
    const existingUids = new Set(existing.map((skill) => skill.uid));
    const connect: Array<{ uid: string }> = [];
    const addedTitles: string[] = [];
    const customSkillsToAdd: string[] = [];
    const seen = new Set<string>();
    const haveTitlesLower = new Set([
      ...existing.map((skill) => skill.title.toLowerCase()),
      ...existingCustomSkills.map((skill) => skill.toLowerCase()),
    ]);

    for (const raw of titles) {
      const title = raw.trim();
      if (!title) continue;
      const key = title.toLowerCase();
      if (seen.has(key) || haveTitlesLower.has(key)) continue;
      seen.add(key);

      const skill = await tx.skill.findFirst({
        where: { title: { equals: title, mode: 'insensitive' } },
        select: { uid: true, title: true },
      });
      if (skill) {
        if (!existingUids.has(skill.uid)) {
          existingUids.add(skill.uid);
          connect.push({ uid: skill.uid });
          addedTitles.push(skill.title);
          haveTitlesLower.add(skill.title.toLowerCase());
        }
      } else {
        customSkillsToAdd.push(title);
        haveTitlesLower.add(key);
      }
    }

    return { connect, addedTitles, customSkillsToAdd };
  }

  private async resolveLocationUid(tx: Prisma.TransactionClient, location: string): Promise<string | null> {
    try {
      const result = await this.locationTransferService.fetchLocation(location, '', null, null, null);
      if (!result?.location?.placeId || !result.location.country) {
        return null;
      }
      const finalLocation = await tx.location.upsert({
        where: { placeId: result.location.placeId },
        update: result.location,
        create: result.location,
      });
      return finalLocation?.uid ?? null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`CV import location geocode failed: ${message}`);
      return null;
    }
  }
}

function isReadable(text: string): boolean {
  return text.replace(/[^\p{L}]/gu, '').length >= CV_PARSE_READABLE_MIN_LETTERS;
}

/** The model answered, but not with JSON that matches the schema. */
function isInvalidAnswerError(error: unknown): boolean {
  return (error as Error | undefined)?.name === 'AI_NoObjectGeneratedError';
}

/**
 * Stops the call after `CV_PARSE_CALL_TIMEOUT_MS`, or at `end` when that is earlier. The error is one that may pass, with
 * a code of its own for the log.
 */
async function withTimeLimit<T>(end: number, call: (abortSignal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), Math.min(CV_PARSE_CALL_TIMEOUT_MS, end - Date.now()));
  try {
    return await call(abort.signal);
  } catch (error) {
    if (!abort.signal.aborted) throw error;
    throw Object.assign(new Error('The model did not answer in time'), {
      name: 'CvModelTimeoutError',
      code: 'MODEL_TIMEOUT',
      isRetryable: true,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Stops waiting for `work`, which itself goes on: the storage client takes no signal. */
export function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error('No answer in time'), { name: 'TimeoutError', code: 'STORAGE_TIMEOUT' })),
      ms
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

const LOST_CONNECTION_CODES = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET'];

/** Timeout, too many requests, or a failed server or proxy (such as 529 of Anthropic), but not 501: not implemented. */
function isPassingHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status !== 501);
}

/**
 * An overloaded API or a lost connection, not a rejected request. The SDK marks a connection that is lost inside a 200
 * answer as final, so that one is known by its code.
 */
function isPassingApiError(error: unknown): boolean {
  const { isRetryable, statusCode } = (error ?? {}) as { isRetryable?: boolean; statusCode?: number };
  if (statusCode && statusCode >= 400) return isRetryable === true && isPassingHttpStatus(statusCode);
  return isRetryable === true || LOST_CONNECTION_CODES.includes(errorCode(error) ?? '');
}

export function yearMonthToDate(value: string): Date {
  const [year, month] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, 1));
}

export function normalizeYearMonth(value: string | null | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (YEAR_MONTH_REGEX.test(trimmed)) return trimmed;
  const yearMonth = trimmed.match(/^(\d{4})-(\d{1,2})$/);
  if (yearMonth) {
    const month = Number(yearMonth[2]);
    if (month >= 1 && month <= 12) {
      return `${yearMonth[1]}-${String(month).padStart(2, '0')}`;
    }
  }
  return '';
}

/**
 * A job needs a title and a company: `apply` skips one without them, `MemberExperience` requires both, and the review
 * card has no field to add them, so a kept one would be ticked and saved without being added.
 */
export function normalizeParsedProfile(raw: {
  role?: string | null;
  location?: string | null;
  skills?: string[];
  experiences?: Array<{
    title?: string | null;
    company?: string | null;
    description?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    isCurrent?: boolean;
    location?: string | null;
  }>;
}): ParsedCvProfile {
  const experiences: ParsedCvExperience[] = (raw.experiences ?? [])
    .map((experience, index) => {
      const isCurrent = Boolean(experience.isCurrent);
      return {
        key: `parsed-${index + 1}`,
        title: (experience.title ?? '').trim(),
        company: (experience.company ?? '').trim(),
        description: toHtmlParagraph(experience.description ?? ''),
        startDate: normalizeYearMonth(experience.startDate),
        endDate: isCurrent ? null : normalizeYearMonth(experience.endDate) || null,
        isCurrent,
        location: (experience.location ?? '').trim(),
      };
    })
    .filter((experience) => experience.title && experience.company);

  return {
    role: (raw.role ?? '').trim(),
    location: (raw.location ?? '').trim(),
    skills: uniqueTrimmed(raw.skills ?? []),
    experiences,
  };
}

function uniqueTrimmed(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function toHtmlParagraph(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (/<[a-z][\s\S]*>/i.test(trimmed)) return trimmed;
  const escaped = trimmed.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<p>${escaped.replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br/>')}</p>`;
}
