/** Goes up with every change of the prompt or the output checks. Not part of `inputHash`. */
export const CANDIDATE_SUMMARY_PROMPT_VERSION = 1;

/** The most characters of candidate data (as JSON) in one call. */
export const SUMMARY_INPUT_MAX_CHARS = 12_000;

/** A CV still `PROCESSING` after this long lost its parse (the pod restarted) and counts as failed. */
export const CV_PROCESSING_STALE_MS = 15 * 60 * 1000;

export const SUMMARY_MODEL_TIMEOUT_MS = 30_000;

export const BRIEF_MIN_CHARS = 20;
export const BRIEF_MAX_CHARS = 160;
export const POINT_MIN_CHARS = 20;
export const POINT_MAX_CHARS = 180;
export const POINTS_MIN = 1;
export const POINTS_MAX = 3;

/** What stands in the text where the member's own name was. */
export const NAME_PLACEHOLDER = 'the candidate';

/** Edits of the bio or experience come in bursts: wait this long after the last one. */
export const SUMMARY_DEBOUNCE_MS = 30_000;

/** How long one run holds a member. Longer than two model calls, so another pod does not pay twice. */
export const SUMMARY_CLAIM_MS = 2 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
/** Waits after the 1st, 2nd and 3rd failed run. After the 4th nothing runs until the input or the prompt changes. */
export const SUMMARY_RETRY_DELAYS_MS = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS];
export const SUMMARY_MAX_ATTEMPTS = SUMMARY_RETRY_DELAYS_MS.length + 1;

export const SUMMARY_SWEEP_CRON = '*/10 * * * *';
export const SUMMARY_SWEEP_LIMIT = 20;
export const SUMMARY_SWEEP_CONCURRENCY = 2;

/**
 * Off unless `true`, in any letter case and spacing: SSM may hold `True`. Off means no triggers, no sweep and
 * `aiSummary: null` on the list. The row of a removed or replaced CV is deleted whatever this says.
 */
export function areCandidateAiSummariesEnabled(): boolean {
  return process.env.CANDIDATE_AI_SUMMARIES_ENABLED?.trim().toLowerCase() === 'true';
}
