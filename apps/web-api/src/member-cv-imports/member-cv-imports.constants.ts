export const MEMBER_CV_PARSE_AI_PROVIDER_ENV = 'MEMBER_CV_PARSE_AI_PROVIDER';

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
