import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, TeamClosureCandidateSource, TeamClosureCandidateState, TeamStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { CacheService } from '../utils/cache/cache.service';
import { AffinityClosureSource, closureKeywords, detectClosureSignals } from './team-closure-signals';
import {
  SYSTEM_REVIEWER,
  activityDismissCooldownDays,
  activityThresholds,
  deadSiteMinScore,
  isAutoConfirmEnabled,
  isDeadSiteAutoConfirmEnabled,
} from './team-closure-config';
import {
  ActivityAutoRule,
  DEAD_SITE_ALIVE_WINDOW_DAYS,
  DEAD_SITE_RULE,
  DeadSiteSignals,
  STRONG_EVIDENCE_RULE,
  evaluateDeadSiteRule,
  hasAdminKeptAlive,
  isProtectedPriority,
} from './dead-site-rule';
import { findAliveSignals } from '../team-activity-scorecard/alive-signals';
import {
  SCORECARD_CHECKED_TEAM_WHERE,
  SCORECARD_EXCLUDED_TEAM_WHERE,
  isScorecardExcludedAccessLevel,
} from '../team-activity-scorecard/scorecard-checked-teams';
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
export const NOT_CHECKED_ACCESS_LEVEL_NOTE = 'Team access level is not checked (L0 or Rejected)';
export const staleScoreNote = (score: number) => `Activity score fell below review threshold (${score})`;

export type ClosureReviewRunResult = {
  scanned: number;
  matched: number;
  created: number;
  refreshed: number;
  skippedReviewed: number;
  autoConfirmed: number;
  staleClosed: number;
  /** Open scorecard candidates of L0 or Rejected teams, dismissed by the system. */
  notCheckedDismissed: number;
  /** Teams closed by the dead-website rule from their open scorecard candidate. */
  deadSiteClosed: number;
};

export type ActivityRouteOutcome = 'auto_confirmed' | 'opened' | 'refreshed' | 'stale_closed' | 'suppressed' | 'noop';

export type ClosureCandidateListQuery = {
  state: TeamClosureCandidateState;
  source?: TeamClosureCandidateSource;
  /** Part of the team name, any case. */
  q?: string;
  /** One team priority. */
  priority?: number;
  sort?: 'detectedAt' | 'score' | 'priority';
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
  team: { select: { uid: true, name: true, status: true, priority: true, logo: { select: { url: true } } } },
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
  team: {
    uid: row.team.uid,
    name: row.team.name,
    status: row.team.status,
    priority: row.team.priority,
    logoUrl: row.team.logo?.url ?? null,
  },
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
          notCheckedDismissed: 0,
          deadSiteClosed: 0,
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
    const scorecard = await this.applyScorecardRules();
    result.notCheckedDismissed = scorecard.notCheckedDismissed;
    result.deadSiteClosed = scorecard.deadSiteClosed;
    if (result.autoConfirmed > 0 || result.deadSiteClosed > 0) await this.cacheService.reset({ service: 'teams' });
    this.logger.log(`Team closure review run: ${JSON.stringify(result)}`);
    return result;
  }

  /**
   * Scorecard steps of the closure review run (LAB-3741), after the Affinity pass:
   * - open scorecard candidates of L0 or Rejected teams are dismissed by the system, because those teams are not
   *   checked;
   * - while the dead-website rule is enabled, every other open scorecard candidate is checked against it with the
   *   stored score and website data, so the existing queue closes without AI calls.
   */
  private async applyScorecardRules(): Promise<{ notCheckedDismissed: number; deadSiteClosed: number }> {
    const dismissed = await this.prisma.teamClosureCandidate.updateMany({
      where: {
        state: TeamClosureCandidateState.OPEN,
        source: TeamClosureCandidateSource.ACTIVITY_SCORECARD,
        team: SCORECARD_EXCLUDED_TEAM_WHERE,
      },
      data: {
        state: TeamClosureCandidateState.DISMISSED,
        reviewedAt: new Date(),
        reviewedByEmail: SYSTEM_REVIEWER,
        reviewNote: NOT_CHECKED_ACCESS_LEVEL_NOTE,
      },
    });
    if (!isDeadSiteAutoConfirmEnabled()) return { notCheckedDismissed: dismissed.count, deadSiteClosed: 0 };

    const minScore = deadSiteMinScore();
    const open = await this.prisma.teamClosureCandidate.findMany({
      where: {
        state: TeamClosureCandidateState.OPEN,
        source: TeamClosureCandidateSource.ACTIVITY_SCORECARD,
        score: { gte: minScore },
        team: { status: TeamStatus.ACTIVE, AND: [SCORECARD_CHECKED_TEAM_WHERE] },
      },
      select: {
        uid: true,
        teamUid: true,
        score: true,
        team: {
          select: {
            priority: true,
            isFund: true,
            activityScorecard: { select: { consecutiveWebsiteFailures: true, website: true } },
          },
        },
      },
    });
    if (open.length === 0) return { notCheckedDismissed: dismissed.count, deadSiteClosed: 0 };

    const history = await this.prisma.teamClosureCandidate.findMany({
      where: {
        teamUid: { in: open.map((row) => row.teamUid) },
        source: TeamClosureCandidateSource.ACTIVITY_SCORECARD,
        state: { in: [TeamClosureCandidateState.DISMISSED, TeamClosureCandidateState.REACTIVATED] },
      },
      select: { teamUid: true, source: true, state: true, reviewedByEmail: true },
    });
    const inputFor = (row: typeof open[number], aliveWithinWindow: boolean | undefined) => ({
      score: row.score as number,
      consecutiveWebsiteFailures: row.team.activityScorecard?.consecutiveWebsiteFailures ?? 0,
      websiteOutcome: (row.team.activityScorecard?.website as { outcome?: string } | null)?.outcome ?? null,
      priority: row.team.priority,
      isFund: row.team.isFund,
      adminKeptAlive: hasAdminKeptAlive(history.filter((item) => item.teamUid === row.teamUid)),
      aliveWithinWindow,
    });
    // Everything but the alive signal first, so the year-long lookup covers only the teams that could close.
    const possible = open.filter((row) => evaluateDeadSiteRule(inputFor(row, false), { minScore }).close);
    if (possible.length === 0) return { notCheckedDismissed: dismissed.count, deadSiteClosed: 0 };
    const alive = await this.aliveTeamsWithinDeadSiteWindow(possible.map((row) => row.teamUid));

    let deadSiteClosed = 0;
    for (const row of possible) {
      const input = inputFor(row, alive ? alive.has(row.teamUid) : undefined);
      const decision = evaluateDeadSiteRule(input, { minScore });
      if (!decision.close) continue;
      if (await this.closeOpenCandidateOnDeadSite(row.uid, row.teamUid, decision.signals)) {
        deadSiteClosed++;
        this.logAutoClose(
          row.teamUid,
          DEAD_SITE_RULE,
          input.score,
          input.consecutiveWebsiteFailures,
          input.websiteOutcome,
          decision.signals.priority
        );
      }
    }
    return { notCheckedDismissed: dismissed.count, deadSiteClosed };
  }

  /** Confirms one open scorecard candidate under the review lock, if it is still open and its team still active. */
  private async closeOpenCandidateOnDeadSite(
    candidateUid: string,
    teamUid: string,
    signals: DeadSiteSignals
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${TEAM_CLOSURE_REVIEW_LOCK_KEY}))::text`;
      const candidate = await tx.teamClosureCandidate.findUnique({
        where: { uid: candidateUid },
        select: { state: true, signals: true, team: { select: { status: true } } },
      });
      if (candidate?.state !== TeamClosureCandidateState.OPEN || candidate.team.status !== TeamStatus.ACTIVE) {
        return false;
      }
      await tx.teamClosureCandidate.update({
        where: { uid: candidateUid },
        data: {
          signals: {
            ...((candidate.signals as Record<string, unknown> | null) ?? {}),
            ...signals,
          } as Prisma.InputJsonValue,
          state: TeamClosureCandidateState.CONFIRMED,
          autoConfirmed: true,
          reviewedAt: new Date(),
          reviewedByEmail: SYSTEM_REVIEWER,
        },
      });
      await tx.team.update({ where: { uid: teamUid }, data: { status: TeamStatus.INACTIVE } });
      return true;
    });
  }

  /**
   * Routes one team's activity score into closure review (LAB-3567 design D7, LAB-3741). Runs under the review
   * lock so it is serialized with the Affinity pass. Two rules close a team without an admin: a score above the
   * auto threshold with strong evidence, and the dead-website rule. Neither closes a priority 1–3 team.
   */
  async routeActivityScore(teamUid: string, input: ActivityScoreInput): Promise<ActivityRouteOutcome> {
    if (input.score === null || input.score === undefined) return 'noop';
    const score = input.score;
    const thresholds = activityThresholds();
    const autoEnabled = isAutoConfirmEnabled();
    const deadSiteEnabled = isDeadSiteAutoConfirmEnabled();
    const minDeadSiteScore = deadSiteMinScore();
    const cooldownMs = activityDismissCooldownDays() * DAY_MS;
    // The year-long alive lookup runs before the lock, and only when the dead-website rule could apply.
    const aliveWithinWindow =
      deadSiteEnabled && score >= minDeadSiteScore ? await this.aliveWithinDeadSiteWindow([teamUid]) : undefined;

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${TEAM_CLOSURE_REVIEW_LOCK_KEY}))::text`;

      const team = await tx.team.findUnique({
        where: { uid: teamUid },
        select: {
          status: true,
          accessLevel: true,
          priority: true,
          isFund: true,
          activityScorecard: { select: { consecutiveWebsiteFailures: true } },
        },
      });
      if (!team || team.status !== TeamStatus.ACTIVE) return { outcome: 'noop' as const };
      if (isScorecardExcludedAccessLevel(team.accessLevel)) return { outcome: 'noop' as const };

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
      if (open && open.source === TeamClosureCandidateSource.AFFINITY) return { outcome: 'noop' as const };

      const now = new Date();
      if (score < thresholds.review) {
        if (!open) return { outcome: 'noop' as const };
        await tx.teamClosureCandidate.update({
          where: { uid: open.uid },
          data: {
            state: TeamClosureCandidateState.DISMISSED,
            reviewedAt: now,
            reviewedByEmail: SYSTEM_REVIEWER,
            reviewNote: staleScoreNote(score),
          },
        });
        return { outcome: 'stale_closed' as const };
      }

      const strongUrls = activityStrongUrls(input.evidence);
      const evidenceHash = activityEvidenceHash(strongUrls, input.websiteOutcome);
      const baseSignals = { type: 'activity', strongUrls, websiteOutcome: input.websiteOutcome ?? null };
      const data = {
        source: TeamClosureCandidateSource.ACTIVITY_SCORECARD,
        score,
        signals: baseSignals as Prisma.InputJsonValue,
        evidence: buildActivityCandidateEvidence(input) as unknown as Prisma.InputJsonValue,
        evidenceHash,
      };
      const failures = team.activityScorecard?.consecutiveWebsiteFailures ?? 0;

      let rule: ActivityAutoRule | null = null;
      let deadSiteSignals: DeadSiteSignals | null = null;
      if (
        autoEnabled &&
        score > thresholds.autoConfirm &&
        strongUrls.length > 0 &&
        !isProtectedPriority(team.priority)
      ) {
        rule = STRONG_EVIDENCE_RULE;
      } else if (deadSiteEnabled) {
        const decision = evaluateDeadSiteRule(
          {
            score,
            consecutiveWebsiteFailures: failures,
            websiteOutcome: input.websiteOutcome ?? null,
            priority: team.priority,
            isFund: team.isFund,
            adminKeptAlive: hasAdminKeptAlive(candidates),
            aliveWithinWindow,
          },
          { minScore: minDeadSiteScore }
        );
        if (decision.close) {
          rule = DEAD_SITE_RULE;
          deadSiteSignals = decision.signals;
        }
      }
      const autoDecision = rule
        ? {
            ...data,
            signals: { ...baseSignals, ...(deadSiteSignals ?? { rule }) } as Prisma.InputJsonValue,
            state: TeamClosureCandidateState.CONFIRMED,
            autoConfirmed: true,
            reviewedAt: now,
            reviewedByEmail: SYSTEM_REVIEWER,
          }
        : null;
      const closed = { outcome: 'auto_confirmed' as const, rule, failures, priority: team.priority };

      if (open) {
        if (autoDecision) {
          await tx.teamClosureCandidate.update({ where: { uid: open.uid }, data: autoDecision });
          await tx.team.update({ where: { uid: teamUid }, data: { status: TeamStatus.INACTIVE } });
          return closed;
        }
        await tx.teamClosureCandidate.update({ where: { uid: open.uid }, data });
        return { outcome: 'refreshed' as const };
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
        if (now.getTime() - decidedAt < cooldownMs && !hasNewStrongUrl) return { outcome: 'suppressed' as const };
      }

      if (autoDecision) {
        await tx.teamClosureCandidate.create({ data: { ...autoDecision, teamUid } });
        await tx.team.update({ where: { uid: teamUid }, data: { status: TeamStatus.INACTIVE } });
        return closed;
      }
      await tx.teamClosureCandidate.create({ data: { ...data, teamUid } });
      return { outcome: 'opened' as const };
    });

    if (result.outcome === 'auto_confirmed') {
      await this.cacheService.reset({ service: 'teams' });
      this.logAutoClose(teamUid, result.rule, score, result.failures, input.websiteOutcome ?? null, result.priority);
    }
    return result.outcome;
  }

  /**
   * Whether each team has any alive signal in the dead-website window. Undefined when the lookup failed: the
   * rule then never closes the team.
   */
  private async aliveWithinDeadSiteWindow(teamUids: string[]): Promise<boolean | undefined> {
    const alive = await this.aliveTeamsWithinDeadSiteWindow(teamUids);
    return alive ? teamUids.some((uid) => alive.has(uid)) : undefined;
  }

  private async aliveTeamsWithinDeadSiteWindow(teamUids: string[]): Promise<Set<string> | undefined> {
    try {
      const signals = await findAliveSignals(this.prisma, teamUids, new Date(), DEAD_SITE_ALIVE_WINDOW_DAYS);
      return new Set(signals.keys());
    } catch (error) {
      this.logger.error(
        `Dead-website alive-signal lookup failed: teams=${teamUids.length} error="${
          error instanceof Error ? error.message : error
        }"`
      );
      return undefined;
    }
  }

  private logAutoClose(
    teamUid: string,
    rule: ActivityAutoRule | null,
    score: number,
    failures: number,
    websiteOutcome: string | null,
    priority: number
  ) {
    this.logger.log(
      `Team auto-closed from activity score: team=${teamUid} rule=${rule} score=${score} failures=${failures} website=${
        websiteOutcome ?? 'none'
      } priority=${priority}`
    );
  }

  async list(query: ClosureCandidateListQuery) {
    const teamWhere: Prisma.TeamWhereInput = {
      ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
      ...(query.priority !== undefined ? { priority: query.priority } : {}),
    };
    const where: Prisma.TeamClosureCandidateWhereInput = {
      state: query.state,
      ...(query.source ? { source: query.source } : {}),
      ...(Object.keys(teamWhere).length ? { team: teamWhere } : {}),
    };
    const newestFirst: Prisma.TeamClosureCandidateOrderByWithRelationInput[] = [{ detectedAt: 'desc' }, { uid: 'asc' }];
    // Only scorecard candidates have a score. Source goes first (AFFINITY < ACTIVITY_SCORECARD), because
    // Postgres puts NULL scores before all others on DESC.
    const byScore: Prisma.TeamClosureCandidateOrderByWithRelationInput[] = [{ source: 'desc' }, { score: 'desc' }];
    const orderBy: Prisma.TeamClosureCandidateOrderByWithRelationInput[] =
      query.sort === 'score'
        ? [...byScore, ...newestFirst]
        : query.sort === 'priority'
        ? [{ team: { priority: 'asc' } }, ...byScore, ...newestFirst]
        : newestFirst;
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
