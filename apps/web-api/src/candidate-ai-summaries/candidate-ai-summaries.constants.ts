/** Goes up with every change of the prompt or the output checks. Not part of `inputHash`. */
export const CANDIDATE_SUMMARY_PROMPT_VERSION = 4;

/** The most characters of candidate data (as JSON) in one call. */
export const SUMMARY_INPUT_MAX_CHARS = 12_000;

/** A CV still `PROCESSING` after this long lost its parse (the pod restarted) and counts as failed. */
export const CV_PROCESSING_STALE_MS = 15 * 60 * 1000;

export const SUMMARY_MODEL_TIMEOUT_MS = 30_000;

/** The wait before the one quick retry of a run, when the provider was busy or could not be reached (503, 429). */
export const SUMMARY_QUICK_RETRY_MS = 3000;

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

/** How long one run holds a member. Longer than three model calls and the quick retry's wait, so another pod does not pay twice. */
export const SUMMARY_CLAIM_MS = 2 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
/**
 * Waits after the 1st, 2nd and 3rd failed run. After 4 runs with a rejected answer nothing runs until the input or the
 * prompt changes. When the provider fails, the last wait repeats without an end.
 */
export const SUMMARY_RETRY_DELAYS_MS = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS];
export const SUMMARY_MAX_ATTEMPTS = SUMMARY_RETRY_DELAYS_MS.length + 1;

/** The most model calls for one member in any 24 hours, whatever they edit or upload. */
export const SUMMARY_CALLS_PER_DAY = 6;
export const SUMMARY_CALLS_WINDOW_MS = 24 * HOUR_MS;

/** Members whose text is read in one go before other requests may run. */
export const SUMMARY_SLICE = 25;

export const SUMMARY_SWEEP_CRON = '*/10 * * * *';
export const SUMMARY_SWEEP_LIMIT = 20;
export const SUMMARY_SWEEP_CONCURRENCY = 2;

/** Every candidate who qualifies, or only these members. An empty list is nobody. */
export type CandidateSummaryScope = 'all' | string[];

/**
 * Off unless `true`, in any letter case and spacing: SSM may hold `True`. Off means no triggers, no sweep and
 * `aiSummary: null` on the list. The row of a removed or replaced CV is deleted whatever this says.
 */
export function areCandidateAiSummariesEnabled(): boolean {
  return process.env.CANDIDATE_AI_SUMMARIES_ENABLED?.trim().toLowerCase() === 'true';
}

/**
 * Whose summaries are made and shown. It fails closed: with the flag off, or with no
 * `CANDIDATE_AI_SUMMARIES_MEMBER_UIDS`, nobody. Everyone only when the whole value is `all`.
 */
export function candidateSummaryScope(): CandidateSummaryScope {
  if (!areCandidateAiSummariesEnabled()) return [];
  const value = process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS?.trim() ?? '';
  if (value.toLowerCase() === 'all') return 'all';
  const uids = value.split(',').map((uid) => uid.trim());
  return [...new Set(uids.filter(Boolean))];
}

export function isInCandidateSummaryScope(memberUid: string): boolean {
  const scope = candidateSummaryScope();
  return scope === 'all' || scope.includes(memberUid);
}
