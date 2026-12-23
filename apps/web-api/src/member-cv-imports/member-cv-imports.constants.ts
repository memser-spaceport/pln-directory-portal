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

/** Reads of one CV by the model, the first included. */
export const CV_PARSE_MAX_READS = 2;

/** The wait before the second read after an API error, as the AI SDK waits before its first retry. */
export const CV_PARSE_RETRY_DELAY_MS = 2000;
