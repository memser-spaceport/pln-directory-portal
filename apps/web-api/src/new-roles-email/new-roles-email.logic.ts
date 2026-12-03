import { countJobTextMatches, tokenizeJobMatchText } from '../job-openings/job-openings-for-you-match';
import { J3_GENERIC_TITLE_STEMS, J3_MAX_TOPICS } from './new-roles-email.constants';

/**
 * J3 matching (LAB-3505), pure so it is tested without a database. "Roles like the ones you viewed" are the new roles
 * in a category of the roles the member saved, marked interest in or applied to (the signal roles), whose title shares
 * a word with a signal role's title. The words come from the For You tokenizer and prefix rule
 * (`job-openings-for-you-match.ts`); the generic job nouns of `J3_GENERIC_TITLE_STEMS` count only for a signal title
 * that has no other word. The roles rank by how many signal title words they share, then newest.
 */

/** The structured fields of a role, as both a signal and a candidate carry them. */
export type MatchFields = {
  uid: string;
  roleTitle: string;
  roleCategory: string | null;
  department: string | null;
  seniority: string | null;
};

/** One saved role, marked interest or application, and when the member made it. */
export type J3Signal = { role: MatchFields; at: Date };

/** A visible role (a `JobOpeningsQueryService.findNewMatchesSince` row). */
export type J3CandidateRole = MatchFields & {
  teamUid: string | null;
  location: string[];
  publishedAt: Date | null;
  team: { uid: string; name: string; logo: { url: string } | null } | null;
};

/**
 * Roles newer than this are new to the member: the later of the last visit and the newest signal. A signal is made
 * on a visit, so the last visit is never before it; with no `lastSeenAt` (not collected yet) the newest signal stands
 * in for it. Null when there is no signal.
 */
export function newSince(lastSeenAt: Date | null, signals: J3Signal[]): Date | null {
  if (!signals.length) return null;
  const newest = Math.max(...signals.map((signal) => signal.at.getTime()));
  return new Date(Math.max(newest, lastSeenAt?.getTime() ?? 0));
}

/** A category as the J3 gate compares it: trimmed, lower case; empty means none. */
function categoryKey(category: string | null | undefined): string {
  return category?.trim().toLowerCase() ?? '';
}

/** The distinct categories of the signal roles, as stored (trimmed), in signal order. */
export function signalCategories(signals: J3Signal[]): string[] {
  const byKey = new Map<string, string>();
  for (const signal of signals) {
    const key = categoryKey(signal.role.roleCategory);
    if (key && !byKey.has(key)) byKey.set(key, (signal.role.roleCategory ?? '').trim());
  }
  return [...byKey.values()];
}

function isGenericTitleWord(token: string): boolean {
  return J3_GENERIC_TITLE_STEMS.some((stem) => token.startsWith(stem));
}

/**
 * The words the signal roles score with: from each distinct signal role's title, its words that are not generic job
 * nouns, or all of its words when every one is generic ("Engineer" alone still counts).
 */
export function signalTitleTokens(signals: J3Signal[]): Set<string> {
  const titles = new Map(signals.map((signal) => [signal.role.uid, signal.role.roleTitle]));
  const tokens = new Set<string>();
  for (const title of titles.values()) {
    const words = [...tokenizeJobMatchText([title])];
    const specific = words.filter((word) => !isGenericTitleWord(word));
    for (const word of specific.length ? specific : words) tokens.add(word);
  }
  return tokens;
}

/**
 * A candidate's title words, worked out once per row: a run matches the same rows against every member. Keyed by the
 * row object, so the cache goes with the run's role list.
 */
const candidateTokenCache = new WeakMap<J3CandidateRole, Set<string>>();
function candidateTokens(role: J3CandidateRole): Set<string> {
  let tokens = candidateTokenCache.get(role);
  if (!tokens) {
    tokens = tokenizeJobMatchText([role.roleTitle]);
    candidateTokenCache.set(role, tokens);
  }
  return tokens;
}

/**
 * The new roles like the signal roles, best first. A role matches when it was published after `since`; it is in one of
 * the signal roles' categories (no gate when no signal role has a category); its title shares at least one scoring
 * word with a signal title (`signalTitleTokens`, by the For You prefix rule); and it is not a role the member applied
 * to or already has as a signal, nor a role of one of the member's own teams. Order: the number of distinct scoring
 * words in the title, most first, then newest, then uid. {N} counts them all; the cards are the first 3.
 */
export function matchNewRoles<T extends J3CandidateRole>(args: {
  signals: J3Signal[];
  candidates: T[];
  since: Date;
  appliedRoleUids: ReadonlySet<string>;
  ownTeamUids: ReadonlySet<string>;
}): T[] {
  const signalTokens = signalTitleTokens(args.signals);
  if (!signalTokens.size) return [];
  const categories = new Set(signalCategories(args.signals).map(categoryKey));
  const signalRoleUids = new Set(args.signals.map((signal) => signal.role.uid));
  const scored: Array<{ role: T; score: number; published: number }> = [];
  for (const role of args.candidates) {
    if (!role.publishedAt || role.publishedAt.getTime() <= args.since.getTime()) continue;
    if (!role.team || !role.teamUid || args.ownTeamUids.has(role.teamUid)) continue;
    if (args.appliedRoleUids.has(role.uid) || signalRoleUids.has(role.uid)) continue;
    if (categories.size && !categories.has(categoryKey(role.roleCategory))) continue;
    const score = countJobTextMatches(signalTokens, candidateTokens(role));
    if (score >= 1) scored.push({ role, score, published: role.publishedAt.getTime() });
  }
  return scored
    .sort((a, b) => b.score - a.score || b.published - a.published || a.role.uid.localeCompare(b.role.uid))
    .map(({ role }) => role);
}

/**
 * The email's {topics}: the role categories of the distinct signal roles, most frequent first, then by name; at most
 * two.
 */
export function topRoleCategories(signals: J3Signal[], limit = J3_MAX_TOPICS): string[] {
  const roles = new Map(signals.map((signal) => [signal.role.uid, signal.role]));
  const counts = new Map<string, number>();
  for (const role of roles.values()) {
    const category = role.roleCategory?.trim();
    if (category) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
    .slice(0, limit)
    .map(([category]) => category);
}

/**
 * The categories of the "See all new roles" board filter: the categories of the matched roles that are also signal
 * categories, most roles first, as stored (the board filters on exact `roleCategory` values). Null when a matched role
 * has no category, because the filter would hide it; empty when no signal role has a category. Either way the link is
 * then unfiltered.
 */
export function boardCategories(
  roles: Array<Pick<MatchFields, 'roleCategory'>>,
  signalCategoryNames: readonly string[]
): string[] | null {
  const wanted = new Set(signalCategoryNames.map(categoryKey).filter(Boolean));
  const counts = new Map<string, number>();
  for (const role of roles) {
    const category = role.roleCategory;
    if (!category?.trim()) return null;
    if (wanted.has(categoryKey(category))) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
    .map(([c]) => c);
}
