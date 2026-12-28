/**
 * Env-driven settings for automatic closure and the team activity scorecard (LAB-3567).
 * Every value is read per call, so a config change applies without a restart of the logic that reads it.
 */

export const DEFAULT_AUTO_CONFIRM_THRESHOLD = 95;
export const DEFAULT_REVIEW_THRESHOLD = 50;
export const DEFAULT_AI_MAX_PER_RUN = 500;
export const DEFAULT_RESCORE_DAYS = 30;
export const DEFAULT_DISMISS_COOLDOWN_DAYS = 90;
export const DEFAULT_DEAD_SITE_MIN_SCORE = 80;
export const MAX_AI_PER_RUN = 500;

/** The reviewer recorded on decisions a rule made without an admin. */
export const SYSTEM_REVIEWER = 'system';

export const isTrue = (value: string | undefined): boolean => (value ?? '').trim().toLowerCase() === 'true';

export const intInRange = (raw: string | undefined, fallback: number, min: number, max: number): number => {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
};

/** Automatic closure (Affinity deal status, very high activity score). Off unless explicitly "true". */
export function isAutoConfirmEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTrue(env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED);
}

export function isActivityScorecardJobEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTrue(env.TEAM_ACTIVITY_SCORECARD_JOB_ENABLED);
}

export type ActivityThresholds = {
  /** A score strictly above this, with strong evidence, closes the team automatically. */
  autoConfirm: number;
  /** A score at or above this opens an admin review candidate. */
  review: number;
};

/** Both thresholds, each bounded to 1–100; a review threshold above the auto threshold falls back to both defaults. */
export function activityThresholds(env: NodeJS.ProcessEnv = process.env): ActivityThresholds {
  const autoConfirm = intInRange(env.TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD, DEFAULT_AUTO_CONFIRM_THRESHOLD, 1, 100);
  const review = intInRange(env.TEAM_ACTIVITY_REVIEW_THRESHOLD, DEFAULT_REVIEW_THRESHOLD, 1, 100);
  if (review > autoConfirm) {
    return { autoConfirm: DEFAULT_AUTO_CONFIRM_THRESHOLD, review: DEFAULT_REVIEW_THRESHOLD };
  }
  return { autoConfirm, review };
}

export function activityAiMaxPerRun(env: NodeJS.ProcessEnv = process.env): number {
  return intInRange(env.TEAM_ACTIVITY_AI_MAX_PER_RUN, DEFAULT_AI_MAX_PER_RUN, 0, MAX_AI_PER_RUN);
}

export function activityRescoreDays(env: NodeJS.ProcessEnv = process.env): number {
  return intInRange(env.TEAM_ACTIVITY_RESCORE_DAYS, DEFAULT_RESCORE_DAYS, 1, 365);
}

export function activityDismissCooldownDays(env: NodeJS.ProcessEnv = process.env): number {
  return intInRange(env.TEAM_ACTIVITY_DISMISS_COOLDOWN_DAYS, DEFAULT_DISMISS_COOLDOWN_DAYS, 0, 3650);
}

/**
 * The dead-website rule (LAB-3741): closes a low-priority team whose website keeps failing and that shows no
 * alive signal in a year. Off unless explicitly "true"; independent of TEAM_CLOSURE_AUTO_CONFIRM_ENABLED.
 */
export function isDeadSiteAutoConfirmEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTrue(env.TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED);
}

/**
 * The lowest score the dead-website rule closes at, 1–100. A value below the review threshold falls back to the
 * default, because the rule only sees teams that have a review candidate.
 */
export function deadSiteMinScore(env: NodeJS.ProcessEnv = process.env): number {
  const value = intInRange(env.TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE, DEFAULT_DEAD_SITE_MIN_SCORE, 1, 100);
  return value < activityThresholds(env).review ? DEFAULT_DEAD_SITE_MIN_SCORE : value;
}
