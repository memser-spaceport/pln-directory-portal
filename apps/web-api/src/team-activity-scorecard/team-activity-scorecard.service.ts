import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma, TeamClosureCandidateSource, TeamClosureCandidateState, TeamStatus } from '@prisma/client';
import pLimit from 'p-limit';
import { PrismaService } from '../shared/prisma.service';
import { ActivityRouteOutcome, TeamClosureReviewService } from '../team-closure-review/team-closure-review.service';
import {
  activityAiMaxPerRun,
  activityRescoreDays,
  activityThresholds,
} from '../team-closure-review/team-closure-config';
import { ActivityEvidenceItem, websiteOutcomeClass } from '../team-closure-review/team-activity-routing';
import { ALIVE_SIGNAL_SCORE, findAliveSignals } from './alive-signals';
import { SCORECARD_CHECKED_TEAM_WHERE, teamPriority } from './scorecard-checked-teams';
import { TeamActivityAiService } from './team-activity-ai.service';
import { FAILURE_OUTCOMES, SUSPICIOUS_OUTCOMES, WebsiteProbeResult, probeWebsite } from './website-probe';

export const TEAM_ACTIVITY_SCORECARD_LOCK_KEY = 'team-activity-scorecard';
export const CLAIM_LEASE_MS = 2 * 60 * 60 * 1000;
export const MAX_TEAMS_PER_RUN = 5000;
export const PROBE_CONCURRENCY = 10;
export const AI_CONCURRENCY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ScorecardStage = 'ALIVE_SIGNAL' | 'WEBSITE' | 'AI';

/** Stored on TeamActivityScorecard.website. `aiClass` is the suspicion class the last AI score saw. */
export type StoredWebsite = WebsiteProbeResult & { aiClass?: string | null };

export type ScorecardRunResult = {
  claimed: number;
  alive: number;
  probed: number;
  aiEligible: number;
  aiCalls: number;
  aiScored: number;
  aiFailed: number;
  overCap: number;
  costUsd: number;
  routed: Partial<Record<ActivityRouteOutcome, number>>;
};

type ClaimedTeam = {
  uid: string;
  name: string;
  website: string | null;
  linkedinHandler: string | null;
  twitterHandler: string | null;
  shortDescription: string | null;
  priority: number;
  activityScorecard: {
    score: number | null;
    website: Prisma.JsonValue;
    consecutiveWebsiteFailures: number;
    aiScoredAt: Date | null;
  } | null;
};

type Pending = {
  team: ClaimedTeam;
  probe: WebsiteProbeResult | null;
  failures: number;
  suspicious: boolean;
  suspicionClass: string;
  storedWebsite: StoredWebsite | null;
};

const SCORECARD_SELECT = Prisma.validator<Prisma.TeamActivityScorecardSelect>()({
  score: true,
  stage: true,
  aliveSignal: true,
  website: true,
  consecutiveWebsiteFailures: true,
  aiSummary: true,
  aiEvidence: true,
  aiModel: true,
  checkedAt: true,
  aiScoredAt: true,
  team: { select: { uid: true, name: true, status: true, logo: { select: { url: true } } } },
});

type ScorecardRow = Prisma.TeamActivityScorecardGetPayload<{ select: typeof SCORECARD_SELECT }>;

export type ScorecardListQuery = {
  q?: string;
  minScore?: number;
  sort: 'score' | 'checkedAt';
  page: number;
  pageSize: number;
};

const toScorecardResponse = (row: ScorecardRow) => ({
  team: { uid: row.team.uid, name: row.team.name, status: row.team.status, logoUrl: row.team.logo?.url ?? null },
  score: row.score,
  stage: row.stage,
  aliveSignal: row.aliveSignal,
  website: row.website,
  consecutiveWebsiteFailures: row.consecutiveWebsiteFailures,
  aiSummary: row.aiSummary,
  aiEvidence: row.aiEvidence,
  aiModel: row.aiModel,
  checkedAt: row.checkedAt,
  aiScoredAt: row.aiScoredAt,
});

/**
 * Team activity scorecard (LAB-3567). Checks active teams cheapest first: free DB alive signals, then a
 * website probe, then (only where needed and within a per-run cap) an AI web search. Each new score is
 * routed into closure review.
 */
@Injectable()
export class TeamActivityScorecardService {
  private readonly logger = new Logger(TeamActivityScorecardService.name);
  private fullRunActive = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: TeamActivityAiService,
    private readonly closureReview: TeamClosureReviewService
  ) {}

  /**
   * Starts a full run in the background and returns at once: a full run takes minutes, longer than the
   * gateway keeps a request open. The result is logged. A second full run while one is active in this
   * process is refused; claim leases keep runs in other processes from doing the same teams.
   */
  startFullRun(): { started: true } {
    if (this.fullRunActive) throw new ConflictException('A full team activity scorecard run is already in progress');
    this.run().catch((error) =>
      this.logger.error(`Team activity scorecard run failed: ${error instanceof Error ? error.message : error}`)
    );
    return { started: true };
  }

  async run(options: { teamUid?: string } = {}): Promise<ScorecardRunResult> {
    if (options.teamUid) return this.runClaimed(options.teamUid);
    if (this.fullRunActive) throw new ConflictException('A full team activity scorecard run is already in progress');
    this.fullRunActive = true;
    try {
      return await this.runClaimed();
    } finally {
      this.fullRunActive = false;
    }
  }

  private async runClaimed(teamUid?: string): Promise<ScorecardRunResult> {
    const stats: ScorecardRunResult = {
      claimed: 0,
      alive: 0,
      probed: 0,
      aiEligible: 0,
      aiCalls: 0,
      aiScored: 0,
      aiFailed: 0,
      overCap: 0,
      costUsd: 0,
      routed: {},
    };
    const teams = await this.claim(teamUid);
    stats.claimed = teams.length;
    if (teams.length === 0) return stats;

    const claimedUids = new Set(teams.map((team) => team.uid));
    try {
      const now = new Date();
      const alive = await findAliveSignals(this.prisma, [...claimedUids], now);

      const pending: Pending[] = [];
      for (const team of teams) {
        const signal = alive.get(team.uid);
        if (!signal) continue;
        stats.alive++;
        await this.prisma.teamActivityScorecard.update({
          where: { teamUid: team.uid },
          data: {
            score: ALIVE_SIGNAL_SCORE,
            stage: 'ALIVE_SIGNAL',
            aliveSignal: { kind: signal.kind, at: signal.at.toISOString() },
            checkedAt: now,
            claimedAt: null,
          },
        });
        claimedUids.delete(team.uid);
        await this.route(
          team.uid,
          { score: ALIVE_SIGNAL_SCORE, evidence: [], summary: null, websiteOutcome: null },
          stats
        );
      }

      const probeLimit = pLimit(PROBE_CONCURRENCY);
      const unsettled = teams.filter((team) => !alive.has(team.uid));
      const probed = await Promise.all(
        unsettled.map((team) =>
          probeLimit(async (): Promise<Pending> => {
            const previous = (team.activityScorecard?.website ?? null) as StoredWebsite | null;
            const probe = team.website ? await probeWebsite(team.website) : null;
            if (probe) stats.probed++;
            const failures = !probe
              ? 0
              : FAILURE_OUTCOMES.has(probe.outcome)
              ? (team.activityScorecard?.consecutiveWebsiteFailures ?? 0) + 1
              : 0;
            const suspicious = !!probe && (SUSPICIOUS_OUTCOMES.has(probe.outcome) || failures >= 2);
            const suspicionClass = suspicious ? websiteOutcomeClass(probe?.outcome) : 'ok';
            const storedWebsite = probe ? { ...probe, aiClass: previous?.aiClass ?? null } : null;
            return { team, probe, failures, suspicious, suspicionClass, storedWebsite };
          })
        )
      );
      pending.push(...probed);

      const rescoreMs = activityRescoreDays() * DAY_MS;
      const eligible = pending.filter((entry) => this.isAiEligible(entry, now, rescoreMs));
      stats.aiEligible = eligible.length;
      eligible.sort((a, b) => {
        const at = a.team.activityScorecard?.aiScoredAt?.getTime() ?? 0;
        const bt = b.team.activityScorecard?.aiScoredAt?.getTime() ?? 0;
        return (
          teamPriority(a.team.priority) - teamPriority(b.team.priority) ||
          this.aiTier(a) - this.aiTier(b) ||
          at - bt ||
          (a.team.uid < b.team.uid ? -1 : 1)
        );
      });
      const cap = activityAiMaxPerRun();
      const toScore = new Set(eligible.slice(0, cap).map((entry) => entry.team.uid));
      stats.overCap = Math.max(0, eligible.length - cap);

      const aiLimit = pLimit(AI_CONCURRENCY);
      await Promise.all(
        pending.map((entry) =>
          aiLimit(async () => {
            if (!toScore.has(entry.team.uid)) {
              await this.writeWebsiteOnly(entry, now);
              claimedUids.delete(entry.team.uid);
              return;
            }
            stats.aiCalls++;
            const scored = await this.ai.score({
              name: entry.team.name,
              website: entry.team.website,
              linkedinHandler: entry.team.linkedinHandler,
              twitterHandler: entry.team.twitterHandler,
              shortDescription: entry.team.shortDescription,
              websiteProbe: entry.probe,
            });
            if (!scored) {
              stats.aiFailed++;
              await this.writeWebsiteOnly(entry, now);
              claimedUids.delete(entry.team.uid);
              return;
            }
            stats.aiScored++;
            stats.costUsd += scored.usage?.costUsd ?? 0;
            await this.prisma.teamActivityScorecard.update({
              where: { teamUid: entry.team.uid },
              data: {
                score: scored.score,
                stage: 'AI',
                aliveSignal: Prisma.DbNull,
                website: entry.storedWebsite
                  ? ({ ...entry.storedWebsite, aiClass: entry.suspicionClass } as unknown as Prisma.InputJsonValue)
                  : Prisma.DbNull,
                consecutiveWebsiteFailures: entry.failures,
                aiSummary: scored.summary,
                aiEvidence: scored.evidence as unknown as Prisma.InputJsonValue,
                aiModel: scored.model,
                aiUsage: scored.usage ? (scored.usage as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
                checkedAt: now,
                aiScoredAt: now,
                claimedAt: null,
              },
            });
            claimedUids.delete(entry.team.uid);
            await this.route(
              entry.team.uid,
              {
                score: scored.score,
                summary: scored.summary,
                evidence: scored.evidence,
                websiteOutcome: entry.probe?.outcome ?? null,
                model: scored.model,
                scoredAt: now,
              },
              stats
            );
          })
        )
      );
    } finally {
      if (claimedUids.size > 0) {
        await this.prisma.teamActivityScorecard
          .updateMany({ where: { teamUid: { in: [...claimedUids] } }, data: { claimedAt: null } })
          .catch(() => undefined);
      }
    }

    stats.costUsd = Math.round(stats.costUsd * 1_000_000) / 1_000_000;
    this.logger.log(`Team activity scorecard run: ${JSON.stringify(stats)}`);
    return stats;
  }

  /**
   * Scorecards of active teams. Sorted by score, not-scored rows come last. `autoConfirmThreshold` is the
   * score a team must exceed, with strong evidence, to be closed automatically.
   */
  async list(query: ScorecardListQuery) {
    const teamWhere: Prisma.TeamWhereInput = {
      status: TeamStatus.ACTIVE,
      ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
    };
    const skip = (query.page - 1) * query.pageSize;
    const take = query.pageSize;
    const autoConfirmThreshold = activityThresholds().autoConfirm;

    if (query.sort === 'checkedAt' || query.minScore !== undefined) {
      const where: Prisma.TeamActivityScorecardWhereInput = {
        team: teamWhere,
        ...(query.minScore !== undefined ? { score: { gte: query.minScore } } : {}),
      };
      const orderBy: Prisma.TeamActivityScorecardOrderByWithRelationInput[] =
        query.sort === 'score'
          ? [{ score: 'desc' }, { checkedAt: 'desc' }, { teamUid: 'asc' }]
          : [{ checkedAt: 'desc' }, { teamUid: 'asc' }];
      const [rows, total] = await Promise.all([
        this.prisma.teamActivityScorecard.findMany({ where, select: SCORECARD_SELECT, orderBy, skip, take }),
        this.prisma.teamActivityScorecard.count({ where }),
      ]);
      return {
        items: rows.map(toScorecardResponse),
        total,
        page: query.page,
        pageSize: query.pageSize,
        autoConfirmThreshold,
      };
    }

    // Postgres sorts NULL first on DESC; page through scored rows, then not-scored rows.
    const scoredWhere: Prisma.TeamActivityScorecardWhereInput = { team: teamWhere, score: { not: null } };
    const unscoredWhere: Prisma.TeamActivityScorecardWhereInput = { team: teamWhere, score: null };
    const [scoredTotal, unscoredTotal] = await Promise.all([
      this.prisma.teamActivityScorecard.count({ where: scoredWhere }),
      this.prisma.teamActivityScorecard.count({ where: unscoredWhere }),
    ]);
    const rows: ScorecardRow[] = [];
    if (skip < scoredTotal) {
      rows.push(
        ...(await this.prisma.teamActivityScorecard.findMany({
          where: scoredWhere,
          select: SCORECARD_SELECT,
          orderBy: [{ score: 'desc' }, { checkedAt: 'desc' }, { teamUid: 'asc' }],
          skip,
          take,
        }))
      );
    }
    const remaining = take - rows.length;
    if (remaining > 0) {
      rows.push(
        ...(await this.prisma.teamActivityScorecard.findMany({
          where: unscoredWhere,
          select: SCORECARD_SELECT,
          orderBy: [{ checkedAt: 'desc' }, { teamUid: 'asc' }],
          skip: Math.max(0, skip - scoredTotal),
          take: remaining,
        }))
      );
    }
    return {
      items: rows.map(toScorecardResponse),
      total: scoredTotal + unscoredTotal,
      page: query.page,
      pageSize: query.pageSize,
      autoConfirmThreshold,
    };
  }

  /**
   * AI-eligible: never AI-scored or scored before the rescore window; or suspicious now with a suspicion
   * class the last AI score did not see.
   */
  isAiEligible(entry: Pending, now: Date, rescoreMs: number): boolean {
    const scoredAt = entry.team.activityScorecard?.aiScoredAt;
    if (!scoredAt || now.getTime() - scoredAt.getTime() >= rescoreMs) return true;
    return this.hasNewSuspicion(entry);
  }

  /** Suspicious now, with a suspicion class the last AI score did not see. */
  private hasNewSuspicion(entry: Pending): boolean {
    const seenClass = (entry.team.activityScorecard?.website as StoredWebsite | null)?.aiClass ?? 'ok';
    return entry.suspicious && entry.suspicionClass !== seenClass;
  }

  /** Order of AI calls within one priority: new suspicion, then never scored, then rescores, so rescores never hold back a new team. */
  private aiTier(entry: Pending): number {
    const neverScored = !entry.team.activityScorecard?.aiScoredAt;
    if (entry.suspicious && (neverScored || this.hasNewSuspicion(entry))) return 1;
    if (neverScored) return 2;
    return entry.suspicious ? 3 : 4;
  }

  /**
   * Claims a batch under a short advisory-locked transaction and sets a lease on each row; the slow
   * network work then runs outside any transaction. Teams with an open Affinity candidate, and L0 or Rejected
   * teams, are skipped. Teams go in priority order (1 first), then never checked, then the oldest check.
   */
  private async claim(teamUid?: string): Promise<ClaimedTeam[]> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${TEAM_ACTIVITY_SCORECARD_LOCK_KEY}))::text`;
      const leaseCutoff = new Date(Date.now() - CLAIM_LEASE_MS);
      const candidates = await tx.team.findMany({
        where: {
          status: TeamStatus.ACTIVE,
          ...(teamUid ? { uid: teamUid } : {}),
          AND: [SCORECARD_CHECKED_TEAM_WHERE],
          closureCandidates: {
            none: { state: TeamClosureCandidateState.OPEN, source: TeamClosureCandidateSource.AFFINITY },
          },
          OR: [
            { activityScorecard: { is: null } },
            { activityScorecard: { is: { claimedAt: null } } },
            { activityScorecard: { is: { claimedAt: { lt: leaseCutoff } } } },
          ],
        },
        select: { uid: true, priority: true, activityScorecard: { select: { checkedAt: true } } },
      });
      if (candidates.length > MAX_TEAMS_PER_RUN) {
        this.logger.warn(
          `Team activity scorecard run leaves out ${candidates.length - MAX_TEAMS_PER_RUN} of ${
            candidates.length
          } teams`
        );
      }
      const uids = candidates
        .map((team) => ({
          uid: team.uid,
          priority: teamPriority(team.priority),
          checkedAt: team.activityScorecard?.checkedAt?.getTime() ?? -1,
        }))
        .sort((a, b) => a.priority - b.priority || a.checkedAt - b.checkedAt)
        .slice(0, MAX_TEAMS_PER_RUN)
        .map((team) => team.uid);
      if (uids.length === 0) return [];

      const now = new Date();
      await tx.teamActivityScorecard.createMany({ data: uids.map((uid) => ({ teamUid: uid })), skipDuplicates: true });
      await tx.teamActivityScorecard.updateMany({ where: { teamUid: { in: uids } }, data: { claimedAt: now } });

      return tx.team.findMany({
        where: { uid: { in: uids } },
        select: {
          uid: true,
          name: true,
          website: true,
          linkedinHandler: true,
          twitterHandler: true,
          shortDescription: true,
          priority: true,
          activityScorecard: {
            select: { score: true, website: true, consecutiveWebsiteFailures: true, aiScoredAt: true },
          },
        },
      });
    });
  }

  /** Records the probe without a new score; the previous score and aiScoredAt are kept. */
  private async writeWebsiteOnly(entry: Pending, now: Date) {
    await this.prisma.teamActivityScorecard.update({
      where: { teamUid: entry.team.uid },
      data: {
        stage: 'WEBSITE',
        aliveSignal: Prisma.DbNull,
        website: entry.storedWebsite ? (entry.storedWebsite as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        consecutiveWebsiteFailures: entry.failures,
        checkedAt: now,
        claimedAt: null,
      },
    });
  }

  private async route(
    teamUid: string,
    input: {
      score: number;
      summary: string | null;
      evidence: ActivityEvidenceItem[];
      websiteOutcome: string | null;
      model?: string;
      scoredAt?: Date;
    },
    stats: ScorecardRunResult
  ) {
    try {
      const outcome = await this.closureReview.routeActivityScore(teamUid, input);
      stats.routed[outcome] = (stats.routed[outcome] ?? 0) + 1;
    } catch (error) {
      this.logger.error(
        `Routing activity score failed: team=${teamUid} error="${error instanceof Error ? error.message : error}"`
      );
    }
  }
}
