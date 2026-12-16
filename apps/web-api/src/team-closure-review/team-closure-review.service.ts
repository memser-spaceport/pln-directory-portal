import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, TeamClosureCandidateSource, TeamClosureCandidateState, TeamStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { CacheService } from '../utils/cache/cache.service';
import { AffinityClosureSource, closureKeywords, detectClosureSignals } from './team-closure-signals';
import {
  SYSTEM_REVIEWER,
  activityDismissCooldownDays,
  activityThresholds,
  isAutoConfirmEnabled,
} from './team-closure-config';
import {
  ActivityScoreInput,
  activityEvidenceHash,
  activityStrongUrls,
  buildActivityCandidateEvidence,
} from './team-activity-routing';

export const TEAM_CLOSURE_REVIEW_LOCK_KEY = 'team-closure-review';
const RUN_TX_TIMEOUT_MS = 120_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const STALE_AFFINITY_NOTE = 'Affinity evidence no longer present';
export const SUPERSEDED_BY_AFFINITY_NOTE = 'Superseded by Affinity evidence';
export const staleScoreNote = (score: number) => `Activity score fell below review threshold (${score})`;

export type ClosureReviewRunResult = {
  scanned: number;
  matched: number;
  created: number;
  refreshed: number;
  skippedReviewed: number;
  autoConfirmed: number;
  staleClosed: number;
};

export type ActivityRouteOutcome = 'auto_confirmed' | 'opened' | 'refreshed' | 'stale_closed' | 'suppressed' | 'noop';

export type ClosureCandidateListQuery = {
  state: TeamClosureCandidateState;
  source?: TeamClosureCandidateSource;
  /** Part of the team name, any case. */
  q?: string;
  sort?: 'detectedAt' | 'score';
  page: number;
  pageSize: number;
};

export type ClosureOutcomeCounts = {
  open: number;
  adminConfirmed: number;
  autoConfirmed: number;
  adminDismissed: number;
  systemDismissed: number;
  reactivated: number;
};

const CANDIDATE_SELECT = Prisma.validator<Prisma.TeamClosureCandidateSelect>()({
  uid: true,
  state: true,
  source: true,
  score: true,
  autoConfirmed: true,
  signals: true,
  evidence: true,
  detectedAt: true,
  reviewedAt: true,
  reviewedByEmail: true,
  reviewNote: true,
  reactivatedAt: true,
  reactivatedByEmail: true,
  team: { select: { uid: true, name: true, status: true, logo: { select: { url: true } } } },
});

type CandidateRow = Prisma.TeamClosureCandidateGetPayload<{ select: typeof CANDIDATE_SELECT }>;

const toCandidateResponse = (row: CandidateRow) => ({
  uid: row.uid,
  state: row.state,
  source: row.source,
  score: row.score,
  autoConfirmed: row.autoConfirmed,
  signals: row.signals,
  evidence: row.evidence,
  detectedAt: row.detectedAt,
  reviewedAt: row.reviewedAt,
  reviewedByEmail: row.reviewedByEmail,
  reviewNote: row.reviewNote,
  reactivatedAt: row.reactivatedAt,
  reactivatedByEmail: row.reactivatedByEmail,
  team: { uid: row.team.uid, name: row.team.name, status: row.team.status, logoUrl: row.team.logo?.url ?? null },
});

const emptyCounts = (): ClosureOutcomeCounts => ({
  open: 0,
  adminConfirmed: 0,
  autoConfirmed: 0,
  adminDismissed: 0,
  systemDismissed: 0,
  reactivated: 0,
});

export function isTeamClosureReviewJobEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.TEAM_CLOSURE_REVIEW_JOB_ENABLED ?? '').trim().toLowerCase() === 'true';
}

/**
 * Team closure review (LAB-3393, LAB-3567). Candidates come from two sources:
 * - Affinity: a closure keyword on the linked company. A deal-status match closes the team automatically
 *   while auto-confirm is enabled; any other match waits for an admin.
 * - Activity scorecard: a score at or above the review threshold. A score above the auto threshold with
 *   strong evidence closes the team automatically while auto-confirm is enabled.
 * Admins confirm (team → INACTIVE), dismiss, or reactivate a confirmed team.
 */
@Injectable()
export class TeamClosureReviewService {
  private readonly logger = new Logger(TeamClosureReviewService.name);

  constructor(private readonly prisma: PrismaService, private readonly cacheService: CacheService) {}

  /**
   * One Affinity review pass, serialized across API instances by a transaction-scoped advisory lock.
   * For each matching team: an open candidate is refreshed (or auto-confirmed); otherwise a new candidate
   * is created unless the latest reviewed Affinity candidate was decided on the same evidence.
   * Open Affinity candidates of active teams that no longer match are dismissed by the system.
   */
  async runReview(): Promise<ClosureReviewRunResult> {
    const keywords = closureKeywords();
    const autoEnabled = isAutoConfirmEnabled();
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
          autoConfirmed: 0,
          staleClosed: 0,
        };
        const matchedTeamUids = matches.map((entry) => entry.teamUid);
        const now = new Date();

        const existing = matchedTeamUids.length
          ? await tx.teamClosureCandidate.findMany({
              where: { teamUid: { in: matchedTeamUids } },
              select: { uid: true, teamUid: true, state: true, source: true, evidenceHash: true },
              orderBy: { detectedAt: 'desc' },
            })
          : [];
        const openByTeam = new Map<string, { uid: string; evidenceHash: string; source: TeamClosureCandidateSource }>();
        const latestReviewedByTeam = new Map<string, string>();
        for (const row of existing) {
          if (row.state === TeamClosureCandidateState.OPEN) {
            openByTeam.set(row.teamUid, row);
          } else if (row.source === TeamClosureCandidateSource.AFFINITY && !latestReviewedByTeam.has(row.teamUid)) {
            latestReviewedByTeam.set(row.teamUid, row.evidenceHash);
          }
        }

        for (const { teamUid, companyUid, match } of matches) {
          if (!match) continue;
          const auto = autoEnabled && match.signals.some((signal) => signal.field === 'dealStatus');
          const data = {
            source: TeamClosureCandidateSource.AFFINITY,
            affinityCompanyUid: companyUid,
            signals: match.signals as unknown as Prisma.InputJsonValue,
            evidence: match.evidence as unknown as Prisma.InputJsonValue,
            evidenceHash: match.evidenceHash,
          };
          const autoDecision = {
            state: TeamClosureCandidateState.CONFIRMED,
            autoConfirmed: true,
            reviewedAt: now,
            reviewedByEmail: SYSTEM_REVIEWER,
          };

          let open = openByTeam.get(teamUid);
          if (open && open.source !== TeamClosureCandidateSource.AFFINITY) {
            // Affinity evidence outranks an activity score: close the scorecard candidate and decide on Affinity.
            await tx.teamClosureCandidate.update({
              where: { uid: open.uid },
              data: {
                state: TeamClosureCandidateState.DISMISSED,
                reviewedAt: now,
                reviewedByEmail: SYSTEM_REVIEWER,
                reviewNote: SUPERSEDED_BY_AFFINITY_NOTE,
              },
            });
            stats.staleClosed++;
            open = undefined;
          }

          if (open) {
            if (auto) {
              await tx.teamClosureCandidate.update({ where: { uid: open.uid }, data: { ...data, ...autoDecision } });
              await tx.team.update({ where: { uid: teamUid }, data: { status: TeamStatus.INACTIVE } });
              stats.autoConfirmed++;
            } else if (open.evidenceHash !== match.evidenceHash) {
              await tx.teamClosureCandidate.update({ where: { uid: open.uid }, data });
              stats.refreshed++;
            }
            continue;
          }
          if (latestReviewedByTeam.get(teamUid) === match.evidenceHash) {
            stats.skippedReviewed++;
            continue;
          }
          if (auto) {
            await tx.teamClosureCandidate.create({ data: { ...data, ...autoDecision, teamUid } });
            await tx.team.update({ where: { uid: teamUid }, data: { status: TeamStatus.INACTIVE } });
            stats.autoConfirmed++;
          } else {
            await tx.teamClosureCandidate.create({ data: { ...data, teamUid } });
            stats.created++;
          }
        }

        const stale = await tx.teamClosureCandidate.updateMany({
          where: {
            state: TeamClosureCandidateState.OPEN,
            source: TeamClosureCandidateSource.AFFINITY,
            team: { status: TeamStatus.ACTIVE },
            ...(matchedTeamUids.length ? { teamUid: { notIn: matchedTeamUids } } : {}),
          },
          data: {
            state: TeamClosureCandidateState.DISMISSED,
            reviewedAt: now,
            reviewedByEmail: SYSTEM_REVIEWER,
            reviewNote: STALE_AFFINITY_NOTE,
          },
        });
        stats.staleClosed += stale.count;
        return stats;
      },
      { timeout: RUN_TX_TIMEOUT_MS, maxWait: RUN_TX_TIMEOUT_MS }
    );
    if (result.autoConfirmed > 0) await this.cacheService.reset({ service: 'teams' });
    this.logger.log(`Team closure review run: ${JSON.stringify(result)}`);
    return result;
  }

  /**
   * Routes one team's activity score into closure review (design D7). Runs under the review lock so it is
   * serialized with the Affinity pass.
   */
  async routeActivityScore(teamUid: string, input: ActivityScoreInput): Promise<ActivityRouteOutcome> {
    if (input.score === null || input.score === undefined) return 'noop';
    const score = input.score;
    const thresholds = activityThresholds();
    const autoEnabled = isAutoConfirmEnabled();
    const cooldownMs = activityDismissCooldownDays() * DAY_MS;

    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${TEAM_CLOSURE_REVIEW_LOCK_KEY}))::text`;

      const team = await tx.team.findUnique({ where: { uid: teamUid }, select: { status: true } });
      if (!team || team.status !== TeamStatus.ACTIVE) return 'noop' as const;

      const candidates = await tx.teamClosureCandidate.findMany({
        where: { teamUid },
        select: {
          uid: true,
          state: true,
          source: true,
          evidenceHash: true,
          signals: true,
          reviewedAt: true,
          reviewedByEmail: true,
          reactivatedAt: true,
        },
        orderBy: { detectedAt: 'desc' },
      });
      const open = candidates.find((row) => row.state === TeamClosureCandidateState.OPEN);
      if (open && open.source === TeamClosureCandidateSource.AFFINITY) return 'noop' as const;

      const now = new Date();
      if (score < thresholds.review) {
        if (!open) return 'noop' as const;
        await tx.teamClosureCandidate.update({
          where: { uid: open.uid },
          data: {
            state: TeamClosureCandidateState.DISMISSED,
            reviewedAt: now,
            reviewedByEmail: SYSTEM_REVIEWER,
            reviewNote: staleScoreNote(score),
          },
        });
        return 'stale_closed' as const;
      }

      const strongUrls = activityStrongUrls(input.evidence);
      const evidenceHash = activityEvidenceHash(strongUrls, input.websiteOutcome);
      const data = {
        source: TeamClosureCandidateSource.ACTIVITY_SCORECARD,
        score,
        signals: {
          type: 'activity',
          strongUrls,
          websiteOutcome: input.websiteOutcome ?? null,
        } as Prisma.InputJsonValue,
        evidence: buildActivityCandidateEvidence(input) as unknown as Prisma.InputJsonValue,
        evidenceHash,
      };
      const auto = autoEnabled && score > thresholds.autoConfirm && strongUrls.length > 0;
      const autoDecision = {
        state: TeamClosureCandidateState.CONFIRMED,
        autoConfirmed: true,
        reviewedAt: now,
        reviewedByEmail: SYSTEM_REVIEWER,
      };

      if (open) {
        if (auto) {
          await tx.teamClosureCandidate.update({ where: { uid: open.uid }, data: { ...data, ...autoDecision } });
          await tx.team.update({ where: { uid: teamUid }, data: { status: TeamStatus.INACTIVE } });
          return 'auto_confirmed' as const;
        }
        await tx.teamClosureCandidate.update({ where: { uid: open.uid }, data });
        return 'refreshed' as const;
      }

      // An admin's decision on a scorecard candidate holds for the cooldown, unless a new strong source appears.
      const reviewed = candidates.find(
        (row) =>
          row.source === TeamClosureCandidateSource.ACTIVITY_SCORECARD &&
          row.state !== TeamClosureCandidateState.OPEN &&
          !(row.state === TeamClosureCandidateState.DISMISSED && row.reviewedByEmail === SYSTEM_REVIEWER)
      );
      if (reviewed) {
        const decidedAt = (reviewed.reactivatedAt ?? reviewed.reviewedAt)?.getTime() ?? 0;
        const reviewedUrls = new Set(
          ((reviewed.signals as { strongUrls?: string[] } | null)?.strongUrls ?? []).map((url) => url.toLowerCase())
        );
        const hasNewStrongUrl = strongUrls.some((url) => !reviewedUrls.has(url.toLowerCase()));
        if (now.getTime() - decidedAt < cooldownMs && !hasNewStrongUrl) return 'suppressed' as const;
      }

      if (auto) {
        await tx.teamClosureCandidate.create({ data: { ...data, ...autoDecision, teamUid } });
        await tx.team.update({ where: { uid: teamUid }, data: { status: TeamStatus.INACTIVE } });
        return 'auto_confirmed' as const;
      }
      await tx.teamClosureCandidate.create({ data: { ...data, teamUid } });
      return 'opened' as const;
    });

    if (outcome === 'auto_confirmed') {
      await this.cacheService.reset({ service: 'teams' });
      this.logger.log(`Team auto-closed from activity score: team=${teamUid} score=${score}`);
    }
    return outcome;
  }

  async list(query: ClosureCandidateListQuery) {
    const where: Prisma.TeamClosureCandidateWhereInput = {
      state: query.state,
      ...(query.source ? { source: query.source } : {}),
      ...(query.q ? { team: { name: { contains: query.q, mode: 'insensitive' } } } : {}),
    };
    const newestFirst: Prisma.TeamClosureCandidateOrderByWithRelationInput[] = [{ detectedAt: 'desc' }, { uid: 'asc' }];
    // Only scorecard candidates have a score. Source goes first (AFFINITY < ACTIVITY_SCORECARD), because
    // Postgres puts NULL scores before all others on DESC.
    const orderBy: Prisma.TeamClosureCandidateOrderByWithRelationInput[] =
      query.sort === 'score' ? [{ source: 'desc' }, { score: 'desc' }, ...newestFirst] : newestFirst;
    const [rows, total] = await Promise.all([
      this.prisma.teamClosureCandidate.findMany({
        where,
        select: CANDIDATE_SELECT,
        orderBy,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.teamClosureCandidate.count({ where }),
    ]);
    return { items: rows.map(toCandidateResponse), total, page: query.page, pageSize: query.pageSize };
  }

  /** Outcome counts by source and decision path. Carries no team or member details. */
  async stats(): Promise<Record<TeamClosureCandidateSource, ClosureOutcomeCounts>> {
    const groups = await this.prisma.teamClosureCandidate.groupBy({
      by: ['source', 'state', 'autoConfirmed', 'reviewedByEmail'],
      _count: { _all: true },
    });
    const result = {
      [TeamClosureCandidateSource.AFFINITY]: emptyCounts(),
      [TeamClosureCandidateSource.ACTIVITY_SCORECARD]: emptyCounts(),
    } as Record<TeamClosureCandidateSource, ClosureOutcomeCounts>;
    for (const group of groups) {
      const counts = result[group.source];
      const n = group._count._all;
      const bySystem = group.reviewedByEmail === SYSTEM_REVIEWER;
      switch (group.state) {
        case TeamClosureCandidateState.OPEN:
          counts.open += n;
          break;
        case TeamClosureCandidateState.CONFIRMED:
          if (group.autoConfirmed) counts.autoConfirmed += n;
          else counts.adminConfirmed += n;
          break;
        case TeamClosureCandidateState.DISMISSED:
          if (bySystem) counts.systemDismissed += n;
          else counts.adminDismissed += n;
          break;
        case TeamClosureCandidateState.REACTIVATED:
          counts.reactivated += n;
          break;
      }
    }
    return result;
  }

  /** Confirms the closure: the team becomes INACTIVE (access level kept), so every deleted-team hide rule applies. */
  async confirm(candidateUid: string, reviewerMemberUid?: string) {
    const reviewedByEmail = await this.reviewerEmail(reviewerMemberUid);
    const row = await this.prisma.$transaction(async (tx) => {
      const candidate = await this.candidateInStateOrThrow(tx, candidateUid, TeamClosureCandidateState.OPEN);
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
      await this.candidateInStateOrThrow(tx, candidateUid, TeamClosureCandidateState.OPEN);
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

  /**
   * Undoes a confirmed closure (manual or automatic): the team is ACTIVE again with its access level kept.
   * The candidate stays as REACTIVATED, so the same evidence does not close the team again.
   */
  async reactivate(candidateUid: string, reviewerMemberUid?: string, note?: string) {
    const reactivatedByEmail = await this.reviewerEmail(reviewerMemberUid);
    const row = await this.prisma.$transaction(async (tx) => {
      const candidate = await this.candidateInStateOrThrow(tx, candidateUid, TeamClosureCandidateState.CONFIRMED);
      await tx.team.update({ where: { uid: candidate.teamUid }, data: { status: TeamStatus.ACTIVE } });
      return tx.teamClosureCandidate.update({
        where: { uid: candidateUid },
        data: {
          state: TeamClosureCandidateState.REACTIVATED,
          reactivatedAt: new Date(),
          reactivatedByEmail,
          ...(note?.trim() ? { reviewNote: note.trim() } : {}),
        },
        select: CANDIDATE_SELECT,
      });
    });
    await this.cacheService.reset({ service: 'teams' });
    this.logger.log(
      `Team closure reactivated: team=${row.team.uid} candidate=${candidateUid} by=${reactivatedByEmail}`
    );
    return toCandidateResponse(row);
  }

  private async candidateInStateOrThrow(
    tx: Prisma.TransactionClient,
    candidateUid: string,
    expected: TeamClosureCandidateState
  ) {
    const candidate = await tx.teamClosureCandidate.findUnique({
      where: { uid: candidateUid },
      select: { uid: true, teamUid: true, state: true },
    });
    if (!candidate) throw new NotFoundException(`Closure candidate not found: ${candidateUid}`);
    if (candidate.state !== expected) {
      throw new ConflictException(`Closure candidate ${candidateUid} is ${candidate.state}, not ${expected}`);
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
