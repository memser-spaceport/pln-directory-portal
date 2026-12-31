const NOISY_NEWS_PATTERNS = [
  /\bnewsletter\b/i,
  /\bdigest\b/i,
  /\bgrant\b/i,
  /\bgrants\b/i,
  /\bproduct (launch|update|note)\b/i,
  /\bnow available\b/i,
  /\brelease notes?\b/i,
];

const RAISE_PATTERNS = [
  /\brais(e|ed|ing)\b/i,
  /\bfunding round\b/i,
  /\bseries [a-f]\b/i,
  /\bseed round\b/i,
  /\bpre-seed\b/i,
  /\bclosed (a |the )?round\b/i,
  /\binvest(ed|ment)\b/i,
  /\bbacked by\b/i,
  /\bcurrently raising\b/i,
  /\braising now\b/i,
  /\bopen round\b/i,
];

export type NewsCandidate = {
  uid: string;
  eventType: string;
  title: string;
  summary: string | null;
  sourceUrl: string;
};

export function isPublicHttpUrl(value: string | null | undefined): boolean {
  if (!value) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isNoisyFundingNews(item: Pick<NewsCandidate, 'title' | 'summary' | 'sourceUrl'>): boolean {
  const text = `${item.title} ${item.summary ?? ''} ${item.sourceUrl}`;
  return NOISY_NEWS_PATTERNS.some((pattern) => pattern.test(text));
}

export function looksLikeRealRaise(item: Pick<NewsCandidate, 'title' | 'summary'>): boolean {
  const text = `${item.title} ${item.summary ?? ''}`;
  return RAISE_PATTERNS.some((pattern) => pattern.test(text));
}

export function keepFundingNewsCandidate(item: NewsCandidate): boolean {
  if (item.eventType !== 'FUNDING') {
    return false;
  }
  if (!isPublicHttpUrl(item.sourceUrl)) {
    return false;
  }
  if (isNoisyFundingNews(item)) {
    return false;
  }
  return looksLikeRealRaise(item);
}

export function isBlockedOrPrivatePage(html: string, status?: number): boolean {
  if (status === 401 || status === 403 || status === 407) {
    return true;
  }
  const sample = html.slice(0, 4000).toLowerCase();
  return (
    sample.includes('sign in to continue') ||
    sample.includes('log in to continue') ||
    sample.includes('please log in') ||
    sample.includes('please sign in') ||
    sample.includes('captcha') ||
    sample.includes('access denied') ||
    sample.includes('enable javascript and cookies')
  );
}

export function slugifyTeamName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function crunchbaseOrgUrl(handler: string): string {
  const slug = handler.replace(/^https?:\/\/(www\.)?crunchbase\.com\/organization\//i, '').replace(/\/+$/, '');
  return `https://www.crunchbase.com/organization/${slug}`;
}

export function dealroomCompanyUrl(slug: string): string {
  return `https://app.dealroom.co/companies/${slug}`;
}

export type ExtractedRound = {
  status: 'OPEN' | 'CLOSED';
  stage: string | null;
  announcedAt: string | null;
  amountUsd: number | null;
  sourceUrl: string;
  sourceName: string;
  investorNames: string[];
  newsItemUid?: string | null;
};

export type ExtractedInvestment = {
  backedTeamName: string;
  announcedAt: string | null;
  amountUsd: number | null;
  sourceUrl: string;
  sourceName: string;
};

export function acceptExtractedRound(round: ExtractedRound, teamName: string, pageText: string): boolean {
  if (!isPublicHttpUrl(round.sourceUrl)) {
    return false;
  }
  if (round.status === 'CLOSED' && !round.announcedAt) {
    return false;
  }
  if (round.status === 'OPEN') {
    const haystack = `${pageText} ${round.stage ?? ''}`.toLowerCase();
    const raisingNow = /raising now|currently raising|open round|is raising|are raising/.test(haystack);
    if (!raisingNow) {
      return false;
    }
  }
  const name = teamName.trim().toLowerCase();
  if (
    name &&
    !pageText.toLowerCase().includes(name) &&
    !round.sourceUrl.toLowerCase().includes(slugifyTeamName(teamName))
  ) {
    return false;
  }
  return true;
}

export function acceptExtractedInvestment(investment: ExtractedInvestment): boolean {
  return isPublicHttpUrl(investment.sourceUrl) && investment.backedTeamName.trim().length > 0;
}
