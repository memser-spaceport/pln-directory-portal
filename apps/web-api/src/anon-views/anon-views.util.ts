import { createHash } from 'crypto';

/** LAB-3554: the header the frontend copies the first-party `plVisitorId` cookie into for signed-out visits. */
export const VISITOR_ID_HEADER = 'x-visitor-id';

/** Anonymous view rows older than this many days are deleted by the daily cleanup. */
export const ANON_VIEW_RETENTION_DAYS = 60;

const VISITOR_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Clients that are not people. A missing User-Agent counts as one. */
const BOT_PATTERN =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|curl|wget|python-requests|httpclient|axios|node-fetch|go-http-client|java\//i;

export function isValidVisitorId(value: unknown): value is string {
  return typeof value === 'string' && VISITOR_ID_PATTERN.test(value);
}

export function isBotUserAgent(userAgent: string | undefined): boolean {
  return !userAgent || BOT_PATTERN.test(userAgent);
}

/** The stored form of a visitor id: a salted SHA-256. The raw id is never stored or logged. */
export function hashVisitorId(visitorId: string): string {
  const salt = process.env.VISITOR_ID_HASH_SALT || 'pl-directory-visitor-id';
  return createHash('sha256').update(`${salt}:${visitorId.toLowerCase()}`).digest('hex');
}
