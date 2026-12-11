import { BROWSER_REQUEST_HEADERS } from '../team-enrichment/team-enrichment-http.util';
import { normalizeHost } from '../team-enrichment/shared/url.util';

/**
 * Free website check for the team activity scorecard (LAB-3567, design D4 step 2).
 * It classifies why a site looks dead. It never scores a team on its own: it only decides whether the
 * team needs an AI check.
 */

export type WebsiteOutcome =
  | 'OK'
  | 'BLOCKED'
  | 'DNS_FAILURE'
  | 'CONNECTION_ERROR'
  | 'HTTP_GONE'
  | 'HTTP_ERROR'
  | 'PARKED'
  | 'FOREIGN_REDIRECT'
  | 'SHUTDOWN_COPY';

export type WebsiteProbeResult = {
  outcome: WebsiteOutcome;
  httpStatus: number | null;
  finalUrl: string | null;
  matchedPhrase: string | null;
};

export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_MAX_BODY_BYTES = 512 * 1024;

/** A failed check: counts toward the "two failures in a row" rule. */
export const FAILURE_OUTCOMES: ReadonlySet<WebsiteOutcome> = new Set([
  'DNS_FAILURE',
  'CONNECTION_ERROR',
  'HTTP_GONE',
  'HTTP_ERROR',
]);

/** A result that makes the team AI-eligible at once. */
export const SUSPICIOUS_OUTCOMES: ReadonlySet<WebsiteOutcome> = new Set([
  'PARKED',
  'FOREIGN_REDIRECT',
  'SHUTDOWN_COPY',
]);

/** Phrases on a domain-parking or for-sale page. */
export const PARKED_PHRASES = [
  'this domain is for sale',
  'domain is for sale',
  'this domain may be for sale',
  'buy this domain',
  'the domain name is for sale',
  'make an offer on this domain',
  'parked free',
  'domain parking',
  'this domain has expired',
  'domain has been registered',
];

/** Hosts of domain-parking and resale services. */
export const PARKING_HOSTS = [
  'sedo.com',
  'sedoparking.com',
  'dan.com',
  'afternic.com',
  'godaddy.com',
  'hugedomains.com',
  'bodis.com',
  'parkingcrew.net',
  'above.com',
  'undeveloped.com',
  'atom.com',
  'squadhelp.com',
];

/** Wording that says the team stopped operating or was absorbed. Matched whole-phrase on visible text. */
export const SHUTDOWN_PHRASES = [
  'we are shutting down',
  "we're shutting down",
  'we have shut down',
  'has shut down',
  'have shut down',
  'is shutting down',
  'ceased operations',
  'has ceased operations',
  'no longer operating',
  'no longer in operation',
  'is being sunset',
  'has been sunset',
  'sunsetting',
  'has been acquired by',
  'have been acquired by',
  'was acquired by',
  'farewell from the team',
  'thank you for being part of our journey',
];

/** Platforms a redirect may land on without meaning the team became another company. */
export const NEUTRAL_REDIRECT_HOSTS = [
  'linktr.ee',
  'notion.site',
  'notion.so',
  'github.io',
  'github.com',
  'gitbook.io',
  'medium.com',
  'substack.com',
  'mirror.xyz',
  'webflow.io',
  'carrd.co',
  'wixsite.com',
  'squarespace.com',
  'vercel.app',
  'netlify.app',
  'framer.website',
  'linkedin.com',
  'x.com',
  'twitter.com',
  'bit.ly',
  'lnkd.in',
];

const CHALLENGE_MARKERS = [
  'just a moment...',
  'attention required! | cloudflare',
  'cf-browser-verification',
  'challenge-platform',
  'checking your browser before accessing',
  'enable javascript and cookies to continue',
];

/** Second-level labels under which a registrable domain has three labels (example.co.uk). */
const MULTI_PART_SUFFIXES = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu']);

const normalizeText = (value: string) =>
  ` ${value
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[^a-z0-9']+/g, ' ')
    .trim()} `;

const normalizePhrase = (phrase: string) => normalizeText(phrase);

/** The first phrase found whole-word in the text, or null. */
export function findPhrase(text: string, phrases: string[]): string | null {
  const haystack = normalizeText(text);
  return phrases.find((phrase) => haystack.includes(normalizePhrase(phrase))) ?? null;
}

/** example.com for blog.example.com; example.co.uk for www.example.co.uk. */
export function registrableDomain(host: string | null): string | null {
  if (!host) return null;
  const labels = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const take =
    labels.length >= 3 && MULTI_PART_SUFFIXES.has(labels[labels.length - 2]) && labels[labels.length - 1].length === 2
      ? 3
      : 2;
  return labels.slice(-take).join('.');
}

const onHostList = (host: string | null, list: string[]) =>
  !!host && list.some((entry) => host === entry || host.endsWith(`.${entry}`));

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'" };

/** Visible text: the page without scripts, styles, comments and tags. */
export function visibleText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|[a-z]+);/gi, (entity, code: string) => {
      if (code.startsWith('#')) return String.fromCharCode(Number(code.slice(1)));
      return ENTITIES[code.toLowerCase()] ?? ' ';
    });
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body || typeof (body as ReadableStream).getReader !== 'function') {
    return (await response.text()).slice(0, maxBytes);
  }
  const reader = (body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
    .toString('utf8')
    .slice(0, maxBytes);
}

const errorCode = (error: unknown): string | undefined => {
  const err = error as { code?: string; cause?: { code?: string } };
  return err?.cause?.code ?? err?.code;
};

const result = (
  outcome: WebsiteOutcome,
  httpStatus: number | null = null,
  finalUrl: string | null = null,
  matchedPhrase: string | null = null
): WebsiteProbeResult => ({ outcome, httpStatus, finalUrl, matchedPhrase });

/** Fetches the website once and classifies the result. Never throws. */
export async function probeWebsite(rawUrl: string, fetchImpl: typeof fetch = fetch): Promise<WebsiteProbeResult> {
  const url = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { ...BROWSER_REQUEST_HEADERS },
    });
  } catch (error) {
    clearTimeout(timer);
    const code = errorCode(error);
    return result(code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'DNS_FAILURE' : 'CONNECTION_ERROR');
  }

  try {
    const status = response.status;
    const finalUrl = response.url || url;
    if (status === 403 || status === 429 || response.headers.get('cf-mitigated') === 'challenge') {
      return result('BLOCKED', status, finalUrl);
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isHtml = /text\/html|application\/xhtml/i.test(contentType);
    const html = isHtml ? await readCapped(response, PROBE_MAX_BODY_BYTES) : '';
    const lowerHtml = html.toLowerCase();
    if (CHALLENGE_MARKERS.some((marker) => lowerHtml.includes(marker))) {
      return result('BLOCKED', status, finalUrl);
    }

    if (status === 404 || status === 410) return result('HTTP_GONE', status, finalUrl);
    if (status >= 500) return result('HTTP_ERROR', status, finalUrl);
    if (status >= 400) return result('BLOCKED', status, finalUrl);

    const finalHost = normalizeHost(finalUrl);
    const text = html ? visibleText(html) : '';

    if (onHostList(finalHost, PARKING_HOSTS)) return result('PARKED', status, finalUrl, finalHost);
    const parkedPhrase = text ? findPhrase(text, PARKED_PHRASES) : null;
    if (parkedPhrase) return result('PARKED', status, finalUrl, parkedPhrase);

    const startDomain = registrableDomain(normalizeHost(url));
    const finalDomain = registrableDomain(finalHost);
    if (
      startDomain &&
      finalDomain &&
      startDomain !== finalDomain &&
      !onHostList(finalHost, NEUTRAL_REDIRECT_HOSTS) &&
      !onHostList(normalizeHost(url), NEUTRAL_REDIRECT_HOSTS)
    ) {
      return result('FOREIGN_REDIRECT', status, finalUrl, finalDomain);
    }

    const shutdownPhrase = text ? findPhrase(text, SHUTDOWN_PHRASES) : null;
    if (shutdownPhrase) return result('SHUTDOWN_COPY', status, finalUrl, shutdownPhrase);

    return result('OK', status, finalUrl);
  } catch {
    return result('CONNECTION_ERROR');
  } finally {
    clearTimeout(timer);
  }
}
