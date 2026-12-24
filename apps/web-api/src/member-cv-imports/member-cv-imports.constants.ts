/** CV parse and the candidate summaries use this model. They do not follow `AI_PROVIDER` or `CLAUDE_MODEL`. */
export const MEMBER_CV_PARSE_MODEL = 'claude-sonnet-5-5';

export const MEMBER_CV_PARSE_MODEL_OPTIONS = {
  providerOverride: 'anthropic' as const,
  modelOverride: MEMBER_CV_PARSE_MODEL,
  useSearchGrounding: false,
};

export const CV_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const CV_IMPORT_MAX_TEXT_CHARS = 100_000;
export const CV_IMPORT_S3_PREFIX = 'cvs';

export const CV_IMPORT_PDF_MIME_TYPES = ['application/pdf', 'application/x-pdf'];

export const CV_PREVIEW_URL_TTL_SECONDS = 3600;

export const YEAR_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Letters in the text of a PDF from which "no jobs" is worth a second read (LAB-3782). A name, a title and one job line
 * have about 60; page numbers or the few words of a scanned file have less than this.
 */
export const CV_PARSE_READABLE_MIN_LETTERS = 40;

/** Model calls of one import over all paths: the first read, the second one and the tries after an API error. */
export const CV_PARSE_MAX_CALLS = 4;

/** The waits before a read is tried again after an API error that may pass. Their number is the number of retries. */
export const CV_PARSE_API_RETRY_DELAYS_MS = [2000, 5000];

/**
 * No model call starts later than this after the start of the parse. The web app stops waiting 60 seconds after the
 * member picks the file (`PARSE_TIMEOUT_MS` in its `useParseCv.ts`): the other 20 seconds are for the upload before the
 * parse, the last call and the 2 seconds between two polls.
 */
export const CV_PARSE_LAST_CALL_START_MS = 40_000;

/**
 * A model call that takes longer is stopped, and counts as an API error that may pass. After one call that hangs, a
 * retry still starts before `CV_PARSE_LAST_CALL_START_MS`.
 */
export const CV_PARSE_CALL_TIMEOUT_MS = 30_000;

/**
 * The re-read of stored CVs by an admin (LAB-3784) is done inside one request, which must end before the 60 seconds of
 * the load balancer. All its times count from the start of that request: no CV is started after the first one, no model
 * call after the second one, and a call that is still open at the third one is stopped.
 */
export const CV_REPARSE_LAST_CV_START_MS = 20_000;
export const CV_REPARSE_LAST_CALL_START_MS = 40_000;
export const CV_REPARSE_END_MS = 50_000;

/** The download of one stored CV, and one check that a file exists. */
export const CV_REPARSE_STORAGE_TIMEOUT_MS = 8_000;

export const CV_REPARSE_PAUSE_MS = 2_000;

/** The batch stops after this many CVs in a row that ended in an API error. */
export const CV_REPARSE_MAX_ERRORS_IN_A_ROW = 2;

/** `retryClaimed` leaves a younger claim alone: a request that is still running may hold it. */
export const CV_REPARSE_CLAIM_IN_USE_MS = 2 * 60_000;

export const CV_REPARSE_FILE_CHECKS_AT_ONCE = 10;

/** For the estimate of the dry run, rounded up from about $0.0047. */
export const CV_REPARSE_COST_PER_CALL_USD = 0.006;
export const CV_REPARSE_COST_ASSUMPTION =
  'An estimate: $0.006 per model call, for about 3,000 tokens in and 1,500 out (thinking included) at $0.30 and $2.50 per 1M tokens, rounded up';
