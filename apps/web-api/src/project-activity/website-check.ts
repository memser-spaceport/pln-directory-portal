import { DAY_IN_MS } from '../constants/time';
import { FAILURE_OUTCOMES, WebsiteOutcome, probeWebsite } from '../team-activity-scorecard/website-probe';
import { WebsiteSignal } from './project-activity-rules';
import { NonPublicAddressError, createPublicFetch } from './public-fetch';

/** Failures in a row, at least a day apart, after which a website counts as dead. */
export const FAILURES_TO_BE_DEAD = 2;
/** One such page is enough. */
const DEAD_PAGES: ReadonlySet<WebsiteOutcome> = new Set(['PARKED', 'SHUTDOWN_COPY']);

export type FailureCount = { failures: number; failedAt: Date | null };
export type WebsiteCheck = FailureCount & {
  signal: WebsiteSignal;
  url: string | null;
  outcome: WebsiteOutcome | null;
  finalUrl: string | null;
};

/** Checks the project's website once. `previous` holds the failures counted so far. Never throws. */
export async function checkWebsite(
  url: string | null,
  previous: FailureCount,
  now: Date,
  fetchImpl: typeof fetch = fetch
): Promise<WebsiteCheck> {
  const reset: FailureCount = { failures: 0, failedAt: null };
  if (!url) {
    return { ...reset, url, outcome: null, finalUrl: null, signal: { state: 'NONE', detail: 'No website link' } };
  }

  let refused = false;
  const publicFetch = createPublicFetch(fetchImpl);
  const { outcome, finalUrl, matchedPhrase } = await probeWebsite(url, (async (input: string, init?: RequestInit) => {
    try {
      return await publicFetch(input, init);
    } catch (error) {
      refused = error instanceof NonPublicAddressError;
      throw error;
    }
  }) as typeof fetch);

  if (refused) {
    const signal: WebsiteSignal = { state: 'NOT_CHECKED', detail: 'Website not checked: not a public address' };
    return { ...reset, url, outcome: null, finalUrl: null, signal };
  }
  if (FAILURE_OUTCOMES.has(outcome)) {
    const counts = !previous.failedAt || now.getTime() - previous.failedAt.getTime() >= DAY_IN_MS;
    const count = counts ? { failures: previous.failures + 1, failedAt: now } : previous;
    const dead = count.failures >= FAILURES_TO_BE_DEAD;
    const detail = `Website unreachable (${outcome}), ${count.failures} failed check${
      count.failures === 1 ? '' : 's'
    } in a row`;
    return { ...count, url, outcome, finalUrl, signal: { state: dead ? 'DEAD' : 'FAILED_ONCE', detail } };
  }
  if (DEAD_PAGES.has(outcome)) {
    const page = outcome === 'PARKED' ? 'a parked domain' : 'a shutdown notice';
    const detail = `Website shows ${page}: "${matchedPhrase ?? finalUrl}"`;
    const signal: WebsiteSignal = { state: 'DEAD', detail, closedPage: true };
    return { ...reset, url, outcome, finalUrl, signal };
  }
  if (outcome === 'OK') {
    return { ...reset, url, outcome, finalUrl, signal: { state: 'OK', detail: 'Website works' } };
  }
  const detail =
    outcome === 'FOREIGN_REDIRECT' ? `Website redirects to ${finalUrl}` : 'Website refuses automated checks';
  return { ...reset, url, outcome, finalUrl, signal: { state: 'UNCLEAR', detail } };
}
