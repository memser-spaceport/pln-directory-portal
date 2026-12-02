import { createHash } from 'crypto';

/**
 * Closure signals read from a team's linked Affinity company (LAB-3393).
 * A match only flags the team for human review; it never changes the team's status.
 */

export const DEFAULT_TEAM_CLOSURE_KEYWORDS = [
  'dead',
  'closed',
  'shut down',
  'shutdown',
  'defunct',
  'ceased',
  'wound down',
  'dissolved',
  // Affinity's deal status for portfolio companies that stopped operating is "Portfolio - Inactive".
  'inactive',
];

/** The Affinity company fields the review reads. */
export type AffinityClosureSource = {
  uid: string;
  affinityOrgId: string;
  name: string;
  dealStatus: string | null;
  tags: string[];
  exitDate: Date | null;
  lastContactAt: Date | null;
  kpiListStatus: string | null;
  pulledAt: Date;
};

export type ClosureSignal =
  | { type: 'keyword'; field: 'dealStatus' | 'tags'; value: string; keyword: string }
  | { type: 'exit'; exitDate: string };

export type ClosureEvidence = {
  affinityOrgId: string;
  affinityCompanyName: string;
  dealStatus: string | null;
  tags: string[];
  exitDate: string | null;
  lastContactAt: string | null;
  kpiListStatus: string | null;
  pulledAt: string;
};

export type ClosureMatch = {
  signals: ClosureSignal[];
  evidence: ClosureEvidence;
  evidenceHash: string;
};

const normalize = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Keywords from `TEAM_CLOSURE_KEYWORDS` (comma-separated), else the defaults. */
export function closureKeywords(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.TEAM_CLOSURE_KEYWORDS;
  const list = raw?.trim() ? raw.split(',') : DEFAULT_TEAM_CLOSURE_KEYWORDS;
  return [...new Set(list.map(normalize).filter(Boolean))];
}

/** Whole-word (or whole-phrase) match, case-insensitive, punctuation ignored: `dead` matches `Dead - Shut down`, not `Undead`. */
export function matchKeyword(value: string, keywords: string[]): string | null {
  const text = ` ${normalize(value)} `;
  return keywords.find((keyword) => text.includes(` ${keyword} `)) ?? null;
}

/** sha256 of the matched signals, independent of order, case and timestamps other than the exit date. */
export function hashSignals(signals: ClosureSignal[]): string {
  const parts = signals
    .map((signal) =>
      signal.type === 'exit'
        ? `exit:${signal.exitDate.slice(0, 10)}`
        : `keyword:${signal.field}:${normalize(signal.value)}:${signal.keyword}`
    )
    .sort();
  return createHash('sha256')
    .update([...new Set(parts)].join('|'))
    .digest('hex');
}

/** The closure signals for one Affinity company, or null when none match. */
export function detectClosureSignals(company: AffinityClosureSource, keywords: string[]): ClosureMatch | null {
  const signals: ClosureSignal[] = [];

  if (company.dealStatus) {
    const keyword = matchKeyword(company.dealStatus, keywords);
    if (keyword) signals.push({ type: 'keyword', field: 'dealStatus', value: company.dealStatus, keyword });
  }
  for (const tag of company.tags ?? []) {
    const keyword = matchKeyword(tag, keywords);
    if (keyword) signals.push({ type: 'keyword', field: 'tags', value: tag, keyword });
  }
  if (company.exitDate) {
    signals.push({ type: 'exit', exitDate: company.exitDate.toISOString() });
  }

  if (signals.length === 0) return null;

  return {
    signals,
    evidence: {
      affinityOrgId: company.affinityOrgId,
      affinityCompanyName: company.name,
      dealStatus: company.dealStatus,
      tags: company.tags ?? [],
      exitDate: company.exitDate?.toISOString() ?? null,
      lastContactAt: company.lastContactAt?.toISOString() ?? null,
      kpiListStatus: company.kpiListStatus,
      pulledAt: company.pulledAt.toISOString(),
    },
    evidenceHash: hashSignals(signals),
  };
}
