import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, TeamClosureCandidateState, TeamStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { CacheService } from '../utils/cache/cache.service';
import { AffinityClosureSource, closureKeywords, detectClosureSignals } from './team-closure-signals';

export const TEAM_CLOSURE_REVIEW_LOCK_KEY = 'team-closure-review';
const RUN_TX_TIMEOUT_MS = 120_000;

export type ClosureReviewRunResult = {
  scanned: number;
  matched: number;
  created: number;
  refreshed: number;
  skippedReviewed: number;
};

export type ClosureCandidateListQuery = {
  state: TeamClosureCandidateState;
  page: number;
  pageSize: number;
};

const CANDIDATE_SELECT = Prisma.validator<Prisma.TeamClosureCandidateSelect>()({
  uid: true,
  state: true,
  signals: true,
  evidence: true,
  detectedAt: true,
  reviewedAt: true,
  reviewedByEmail: true,
  reviewNote: true,
  team: { select: { uid: true, name: true, status: true, logo: { select: { url: true } } } },
});

type CandidateRow = Prisma.TeamClosureCandidateGetPayload<{ select: typeof CANDIDATE_SELECT }>;

const toCandidateResponse = (row: CandidateRow) => ({
  uid: row.uid,
  state: row.state,
  signals: row.signals,
  evidence: row.evidence,
  detectedAt: row.detectedAt,
  reviewedAt: row.reviewedAt,
  reviewedByEmail: row.reviewedByEmail,
  reviewNote: row.reviewNote,
  team: { uid: row.team.uid, name: row.team.name, status: row.team.status, logoUrl: row.team.logo?.url ?? null },
});

export function isTeamClosureReviewJobEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.TEAM_CLOSURE_REVIEW_JOB_ENABLED ?? '').trim().toLowerCase() === 'true';
}

/**
 * Team closure review (LAB-3393): flags active teams whose linked Affinity company shows a closure
 * signal, and lets an admin confirm (team → INACTIVE) or dismiss each candidate. A flag never changes the team.
 */
@Injectable()
export class TeamClosureReviewService {
  private readonly logger = new Logger(TeamClosureReviewService.name);

  constructor(private readonly prisma: PrismaService, private readonly cacheService: CacheService) {}

  /**
   * One review pass, serialized across API instances by a transaction-scoped advisory lock.
   * A team gets a new OPEN candidate unless it already has one (refreshed when the evidence changed)
   * or its latest reviewed candidate was decided on the same evidence.
   */
  async runReview(): Promise<ClosureReviewRunResult> {
    const keywords = closureKeywords();
    const result = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${TEAM_CLOSURE_REVIEW_LOCK_KEY}))::text`;

        const companies = await tx.affinityCompany.findMany({
          where: { teamUid: { not: null }, team: { status: TeamStatus.ACTIVE } },
          select: {
            uid: true,
            affinityOrgId: true,
            name: true,
            dealStatus: true,
            tags: true,
            exitDate: true,
            lastContactAt: true,
            kpiListStatus: true,
            pulledAt: true,
            teamUid: true,
          },
        });

        const matches = companies
          .map((company) => ({
            teamUid: company.teamUid as string,
            companyUid: company.uid,
            match: detectClosureSignals(company as AffinityClosureSource, keywords),
          }))
          .filter((entry) => entry.match !== null);

        const stats: ClosureReviewRunResult = {
          scanned: companies.length,
          matched: matches.length,
          created: 0,
          refreshed: 0,
          skippedReviewed: 0,
        };
        if (matches.length === 0) return stats;

        const existing = await tx.teamClosureCandidate.findMany({
          where: { teamUid: { in: matches.map((entry) => entry.teamUid) } },
          select: { uid: true, teamUid: true, state: true, evidenceHash: true },
          orderBy: { detectedAt: 'desc' },
        });
        const openByTeam = new Map<string, { uid: string; evidenceHash: string }>();
        const latestReviewedByTeam = new Map<string, string>();
        for (const row of existing) {
          if (row.state === TeamClosureCandidateState.OPEN) {
            openByTeam.set(row.teamUid, row);
          } else if (!latestReviewedByTeam.has(row.teamUid)) {
            latestReviewedByTeam.set(row.teamUid, row.evidenceHash);
          }
        }

        for (const { teamUid, companyUid, match } of matches) {
          if (!match) continue;
          const data = {
            affinityCompanyUid: companyUid,
            signals: match.signals as unknown as Prisma.InputJsonValue,
            evidence: match.evidence as unknown as Prisma.InputJsonValue,
            evidenceHash: match.evidenceHash,
          };
          const open = openByTeam.get(teamUid);
          if (open) {
            if (open.evidenceHash !== match.evidenceHash) {
              await tx.teamClosureCandidate.update({ where: { uid: open.uid }, data });
              stats.refreshed++;
            }
            continue;
          }
          if (latestReviewedByTeam.get(teamUid) === match.evidenceHash) {
            stats.skippedReviewed++;
            continue;
          }
          await tx.teamClosureCandidate.create({ data: { ...data, teamUid } });
          stats.created++;
        }
        return stats;
      },
      { timeout: RUN_TX_TIMEOUT_MS, maxWait: RUN_TX_TIMEOUT_MS }
    );
    this.logger.log(`Team closure review run: ${JSON.stringify(result)}`);
    return result;
  }

  async list(query: ClosureCandidateListQuery) {
    const where: Prisma.TeamClosureCandidateWhereInput = { state: query.state };
    const [rows, total] = await Promise.all([
      this.prisma.teamClosureCandidate.findMany({
        where,
        select: CANDIDATE_SELECT,
        orderBy: { detectedAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.teamClosureCandidate.count({ where }),
    ]);
    return { items: rows.map(toCandidateResponse), total, page: query.page, pageSize: query.pageSize };
  }

  /** Confirms the closure: the team becomes INACTIVE (access level kept), so every deleted-team hide rule applies. */
  async confirm(candidateUid: string, reviewerMemberUid?: string) {
    const reviewedByEmail = await this.reviewerEmail(reviewerMemberUid);
    const row = await this.prisma.$transaction(async (tx) => {
      const candidate = await this.openCandidateOrThrow(tx, candidateUid);
      await tx.team.update({ where: { uid: candidate.teamUid }, data: { status: TeamStatus.INACTIVE } });
      return tx.teamClosureCandidate.update({
        where: { uid: candidateUid },
        data: { state: TeamClosureCandidateState.CONFIRMED, reviewedAt: new Date(), reviewedByEmail },
        select: CANDIDATE_SELECT,
      });
    });
    await this.cacheService.reset({ service: 'teams' });
    this.logger.log(`Team closure confirmed: team=${row.team.uid} candidate=${candidateUid} by=${reviewedByEmail}`);
    return toCandidateResponse(row);
  }

  /** Dismisses the candidate; the team is not touched. */
  async dismiss(candidateUid: string, reviewerMemberUid?: string, note?: string) {
    const reviewedByEmail = await this.reviewerEmail(reviewerMemberUid);
    const row = await this.prisma.$transaction(async (tx) => {
      await this.openCandidateOrThrow(tx, candidateUid);
      return tx.teamClosureCandidate.update({
        where: { uid: candidateUid },
        data: {
          state: TeamClosureCandidateState.DISMISSED,
          reviewedAt: new Date(),
          reviewedByEmail,
          reviewNote: note?.trim() || null,
        },
        select: CANDIDATE_SELECT,
      });
    });
    return toCandidateResponse(row);
  }

  private async openCandidateOrThrow(tx: Prisma.TransactionClient, candidateUid: string) {
    const candidate = await tx.teamClosureCandidate.findUnique({
      where: { uid: candidateUid },
      select: { uid: true, teamUid: true, state: true },
    });
    if (!candidate) throw new NotFoundException(`Closure candidate not found: ${candidateUid}`);
    if (candidate.state !== TeamClosureCandidateState.OPEN) {
      throw new ConflictException(`Closure candidate ${candidateUid} is already ${candidate.state}`);
    }
    return candidate;
  }

  /** The admin JWT carries a memberUid, not an email. */
  private async reviewerEmail(memberUid?: string): Promise<string> {
    if (!memberUid) return 'admin';
    const member = await this.prisma.member.findUnique({ where: { uid: memberUid }, select: { email: true } });
    return member?.email ?? memberUid;
  }
}
