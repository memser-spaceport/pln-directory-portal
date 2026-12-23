import { JobSearchStatus, Prisma } from '@prisma/client';
import type { CandidatePoolItem } from 'libs/contracts/src/schema/candidate-pool';
import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';

const DEGREE = /^(MSc|BSc|PhD|MBA|BA|MA)\b/;
const MS_PER_YEAR = 365.25 * 24 * 3600 * 1000;
const SEARCH_TEXT_MAX = 4000;

const GENERIC_ROLE_WORDS = new Set([
  'senior',
  'lead',
  'head',
  'manager',
  'engineer',
  'of',
  'and',
  'the',
  'for',
  'staff',
  'principal',
]);

/** Job Aspirants the pool may show: not deleted, not rejected, not "not looking". */
export function eligibleAspirantWhere(): Prisma.MemberWhereInput {
  return {
    deletedAt: null,
    NOT: { memberApproval: { state: 'REJECTED' } },
    policyAssignmentsV2: { some: { policy: { code: JOB_ASPIRANT_POLICY_CODE } } },
    OR: [{ jobSearchStatus: null }, { jobSearchStatus: { not: JobSearchStatus.NOT_LOOKING } }],
  };
}

/** Members who left the pool for good. `NOT_LOOKING` is not one of them: they may come back (LAB-3740). */
export function leftThePoolWhere(): Prisma.MemberWhereInput {
  return {
    OR: [
      { deletedAt: { not: null } },
      { memberApproval: { state: 'REJECTED' } },
      { policyAssignmentsV2: { none: { policy: { code: JOB_ASPIRANT_POLICY_CODE } } } },
    ],
  };
}

/** Whole years since the first job. Degree titles do not count. Null with no job history. */
export function yearsOfWork(experiences: Array<{ title: string; startDate: Date }>, now = Date.now()): number | null {
  const starts = experiences
    .filter((entry) => !DEGREE.test(entry.title.trim()))
    .map((entry) => entry.startDate.getTime());
  if (!starts.length) return null;
  return Math.max(1, Math.floor((now - Math.min(...starts)) / MS_PER_YEAR));
}

/**
 * Seven signals the row can show. The fraction orders the list. The UI does not print it.
 */
export function completenessScore(input: {
  bio: string | null;
  skillCount: number;
  experienceCount: number;
  hasCv: boolean;
  linkedinHandler: string | null;
  githubHandler: string | null;
  hasLocation: boolean;
  title: string | null;
}): number {
  const hits = [
    Boolean(input.bio?.trim()),
    input.skillCount >= 3,
    input.experienceCount > 0,
    input.hasCv,
    Boolean(input.linkedinHandler?.trim() || input.githubHandler?.trim()),
    input.hasLocation,
    Boolean(input.title?.trim()),
  ].filter(Boolean).length;
  return hits / 7;
}

export function formatPoolLocation(location: { city: string | null; country: string } | null): {
  location: string | null;
  country: string | null;
} {
  if (!location) return { location: null, country: null };
  const country = location.country.trim() || null;
  const city = location.city?.trim() || null;
  return { location: [city, country].filter(Boolean).join(', ') || null, country };
}

export function dedupeSkillTitles(titles: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of titles) {
    const title = raw.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(title);
  }
  return out;
}

export function stripToText(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The text of a candidate that the page's role filter looks in: the twin of the frontend's `candidateHaystack`. */
export function candidateHaystack(
  item: Pick<CandidatePoolItem, 'name' | 'title' | 'company' | 'location' | 'country' | 'skills' | 'searchText'>
): string {
  return [item.name, item.title, item.company, item.location, item.country, item.skills.join(' '), item.searchText]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/** Words a role title is about. A filter, not a score. */
export function roleKeywords(title: string): string[] {
  return title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !GENERIC_ROLE_WORDS.has(word));
}

/** True when any keyword is in the joined profile and CV text. */
export function matchesRoleKeywords(haystack: string, keywords: string[]): boolean {
  if (!keywords.length) return false;
  const text = haystack.toLowerCase();
  return keywords.some((keyword) => text.includes(keyword));
}

export function buildSearchText(parts: Array<string | null | undefined>): string {
  const text = parts
    .map((part) => stripToText(part))
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > SEARCH_TEXT_MAX ? text.slice(0, SEARCH_TEXT_MAX) : text;
}

export function sortPoolItems<T extends { completenessScore: number; joinedAt: string; uid: string }>(items: T[]): T[] {
  return [...items].sort(
    (a, b) =>
      b.completenessScore - a.completenessScore || b.joinedAt.localeCompare(a.joinedAt) || b.uid.localeCompare(a.uid)
  );
}
