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
