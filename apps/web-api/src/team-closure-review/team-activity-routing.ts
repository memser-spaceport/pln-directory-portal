import { createHash } from 'crypto';

/** Evidence kinds the activity AI may return (design D5). */
export const ACTIVITY_EVIDENCE_KINDS = [
  'OFFICIAL_ANNOUNCEMENT',
  'ACQUISITION_PRODUCT_DISCONTINUED',
  'ACQUISITION_OPERATING',
  'NEWS_REPORT',
  'WEBSITE_DOWN',
  'PARKED_DOMAIN',
  'SOCIAL_DORMANT',
  'LINKEDIN_INACTIVE',
  'OTHER',
] as const;
export type ActivityEvidenceKind = typeof ACTIVITY_EVIDENCE_KINDS[number];

/** The only kinds that may count as strong, and only with a source URL. */
export const STRONG_EVIDENCE_KINDS: ReadonlySet<ActivityEvidenceKind> = new Set([
  'OFFICIAL_ANNOUNCEMENT',
  'ACQUISITION_PRODUCT_DISCONTINUED',
]);

export type ActivityEvidenceItem = {
  kind: ActivityEvidenceKind;
  strength: 'STRONG' | 'WEAK';
  url: string | null;
  date: string | null;
  quote: string | null;
};

/** What the scorecard hands closure review for one team. */
export type ActivityScoreInput = {
  score: number | null;
  summary: string | null;
  evidence: ActivityEvidenceItem[];
  websiteOutcome: string | null;
  model?: string | null;
  scoredAt?: Date | null;
};

const isHttpUrl = (value: string | null | undefined): value is string => !!value && /^https?:\/\/\S+$/i.test(value);

/** True when the item may be strong evidence: a strong kind with an http(s) source URL. */
export function qualifiesAsStrong(item: Pick<ActivityEvidenceItem, 'kind' | 'url'>): boolean {
  return STRONG_EVIDENCE_KINDS.has(item.kind) && isHttpUrl(item.url);
}

/** The deduplicated, sorted source URLs of the strong evidence items. */
export function activityStrongUrls(evidence: ActivityEvidenceItem[] | null | undefined): string[] {
  const urls = (evidence ?? [])
    .filter((item) => item.strength === 'STRONG' && qualifiesAsStrong(item))
    .map((item) => (item.url as string).trim());
  return [...new Set(urls)].sort();
}

/** Website outcomes grouped so a 404 → 410 flip does not count as new evidence. */
export function websiteOutcomeClass(outcome: string | null | undefined): string {
  switch (outcome) {
    case 'DNS_FAILURE':
    case 'CONNECTION_ERROR':
    case 'HTTP_GONE':
    case 'HTTP_ERROR':
      return 'unreachable';
    case 'PARKED':
      return 'parked';
    case 'FOREIGN_REDIRECT':
      return 'redirect';
    case 'SHUTDOWN_COPY':
      return 'shutdown-copy';
    default:
      return 'ok';
  }
}

/** sha256 over the strong-evidence URLs and the website outcome class. */
export function activityEvidenceHash(strongUrls: string[], websiteOutcome: string | null | undefined): string {
  const parts = [...strongUrls.map((url) => url.toLowerCase())].sort();
  return createHash('sha256')
    .update(`${parts.join('|')}#${websiteOutcomeClass(websiteOutcome)}`)
    .digest('hex');
}

/** The evidence snapshot stored on an ACTIVITY_SCORECARD candidate. */
export function buildActivityCandidateEvidence(input: ActivityScoreInput) {
  const order = (item: ActivityEvidenceItem) => (item.strength === 'STRONG' ? 0 : 1);
  return {
    score: input.score,
    summary: input.summary,
    evidence: [...(input.evidence ?? [])].sort((a, b) => order(a) - order(b)),
    websiteOutcome: input.websiteOutcome,
    model: input.model ?? null,
    scoredAt: input.scoredAt?.toISOString() ?? null,
  };
}
