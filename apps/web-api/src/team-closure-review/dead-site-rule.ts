import { TeamClosureCandidateSource, TeamClosureCandidateState } from '@prisma/client';
import { teamPriority } from '../team-activity-scorecard/scorecard-checked-teams';
import { SYSTEM_REVIEWER } from './team-closure-config';

/** Names of the scorecard rules that close a team without an admin, stored as `signals.rule`. */
export const STRONG_EVIDENCE_RULE = 'strong_evidence';
export const DEAD_SITE_RULE = 'dead_site';
export type ActivityAutoRule = typeof STRONG_EVIDENCE_RULE | typeof DEAD_SITE_RULE;

/** Failed website checks in a row (DNS, connection, 404/410, 5xx) the dead-website rule needs. */
export const DEAD_SITE_MIN_FAILURES = 2;
/** The only priorities the dead-website rule closes. */
export const DEAD_SITE_PRIORITIES: ReadonlySet<number> = new Set([4, 5, 99]);
/** How far back any alive signal keeps a team open under the dead-website rule. */
export const DEAD_SITE_ALIVE_WINDOW_DAYS = 365;

/** Priority 1–3 teams never close through a scorecard rule; they always go to an admin. */
export function isProtectedPriority(priority: number | null | undefined): boolean {
  return teamPriority(priority) <= 3;
}

export type DeadSiteInput = {
  score: number;
  consecutiveWebsiteFailures: number;
  websiteOutcome: string | null;
  priority: number | null | undefined;
  isFund: boolean;
  /** An admin dismissed or reactivated a scorecard candidate for the team at some point. */
  adminKeptAlive: boolean;
  /** Whether the team has any alive signal within the window; undefined when the lookup failed. */
  aliveWithinWindow: boolean | undefined;
};

/** Stored on the confirmed candidate's `signals`, next to `type`, `strongUrls` and `websiteOutcome`. */
export type DeadSiteSignals = {
  rule: typeof DEAD_SITE_RULE;
  score: number;
  consecutiveWebsiteFailures: number;
  websiteOutcome: string | null;
  priority: number;
  aliveWindowDays: number;
};

export type DeadSiteDecision = { close: true; signals: DeadSiteSignals } | { close: false; reason: string };

/**
 * The dead-website rule (LAB-3741): a team closes without an admin only when a high score, a website that keeps
 * failing and a year without alive signals agree, and the team is a low-priority non-fund an admin never kept.
 */
export function evaluateDeadSiteRule(input: DeadSiteInput, settings: { minScore: number }): DeadSiteDecision {
  const priority = teamPriority(input.priority);
  if (input.score < settings.minScore) return { close: false, reason: 'score' };
  if (input.consecutiveWebsiteFailures < DEAD_SITE_MIN_FAILURES) return { close: false, reason: 'website' };
  if (!DEAD_SITE_PRIORITIES.has(priority)) return { close: false, reason: 'priority' };
  if (input.isFund) return { close: false, reason: 'fund' };
  if (input.adminKeptAlive) return { close: false, reason: 'admin_kept_alive' };
  if (input.aliveWithinWindow === undefined) return { close: false, reason: 'alive_lookup_failed' };
  if (input.aliveWithinWindow) return { close: false, reason: 'alive_signal' };
  return {
    close: true,
    signals: {
      rule: DEAD_SITE_RULE,
      score: input.score,
      consecutiveWebsiteFailures: input.consecutiveWebsiteFailures,
      websiteOutcome: input.websiteOutcome,
      priority,
      aliveWindowDays: DEAD_SITE_ALIVE_WINDOW_DAYS,
    },
  };
}

/** True when an admin dismissed or reactivated any scorecard candidate of the team. */
export function hasAdminKeptAlive(
  candidates: { source: TeamClosureCandidateSource; state: TeamClosureCandidateState; reviewedByEmail: string | null }[]
): boolean {
  return candidates.some(
    (row) =>
      row.source === TeamClosureCandidateSource.ACTIVITY_SCORECARD &&
      (row.state === TeamClosureCandidateState.REACTIVATED ||
        (row.state === TeamClosureCandidateState.DISMISSED && row.reviewedByEmail !== SYSTEM_REVIEWER))
  );
}
