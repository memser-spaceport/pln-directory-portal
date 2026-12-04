import { countJobTextMatches, tokenizeJobMatchText } from '../job-openings/job-openings-for-you-match';
import {
  J3_GENERIC_TITLE_STEMS,
  J3_MAX_TOPICS,
  J3_MIN_LOCATED_SIGNAL_ROLES,
  J3_REMOTE_LOCATION_WORDS,
} from './new-roles-email.constants';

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
export type J3Signal = { role: MatchFields & { location: string[] }; at: Date };

/** A visible role (a `JobOpeningsQueryService.findNewMatchesSince` row). */
export type J3CandidateRole = MatchFields & {
  teamUid: string | null;
  location: string[];
  /** The board's work mode; `remote` and `distributed` are the board's "Remote" (LAB-3535). */
  workMode?: string | null;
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

/**
 * J3 location filter (LAB-3535). When the member's recent roles show one clear location, J3 keeps only the new roles
 * there, plus remote roles and roles with no location. The signal is the same as for matching: the roles the member
 * saved, marked interest in or applied to in the last 90 days (role views are not stored on the backend).
 */

/** A `JobOpening.location` entry as J3 compares it: trimmed, lower case, inner spaces collapsed. */
export function locationKey(entry: string): string {
  return entry.trim().toLowerCase().replace(/\s+/g, ' ');
}

// The words are plain letters and spaces, so they go into the pattern as they are.
const REMOTE_LOCATION = new RegExp(`\\b(?:${J3_REMOTE_LOCATION_WORDS.join('|')})\\b`);

/** A normalized entry that names no fixed place: it has a word of `J3_REMOTE_LOCATION_WORDS`. */
export function isRemoteLocation(key: string): boolean {
  return REMOTE_LOCATION.test(key);
}

/** A role's places (its normalized, non-empty, non-remote entries) and whether it has a remote entry. */
export function roleLocations(location: readonly string[]): { places: Set<string>; remote: boolean } {
  const places = new Set<string>();
  let remote = false;
  for (const entry of location) {
    const key = locationKey(entry);
    if (!key) continue;
    if (isRemoteLocation(key)) remote = true;
    else places.add(key);
  }
  return { places, remote };
}

/** What the location filter is for one member; also the `renderOnly` report (without the match counts). */
export type J3LocationFilter = {
  applied: boolean;
  /** The shared places, normalized and sorted; empty when the filter is off. */
  locations: string[];
  /** Distinct signal roles (by uid) with at least one place. */
  locatedSignalRoleCount: number;
};

/**
 * The member's clear location: the places every distinct signal role with a place has in common, when there are at
 * least 2 such roles (two signals on one role count once). Off when fewer roles have a place or they share none.
 */
export function signalLocationFilter(signals: J3Signal[]): J3LocationFilter {
  const byRole = new Map(signals.map((signal) => [signal.role.uid, signal.role.location]));
  const located = [...byRole.values()].map((location) => roleLocations(location).places).filter((p) => p.size);
  const locatedSignalRoleCount = located.length;
  if (locatedSignalRoleCount < J3_MIN_LOCATED_SIGNAL_ROLES) {
    return { applied: false, locations: [], locatedSignalRoleCount };
  }
  const shared = [...located[0]].filter((place) => located.every((places) => places.has(place))).sort();
  return { applied: shared.length > 0, locations: shared, locatedSignalRoleCount };
}

/** A role the board counts as remote: a remote location entry, or the work mode `remote` or `distributed`. */
function isRemoteRole(role: Pick<J3CandidateRole, 'location' | 'workMode'>, remoteEntry: boolean): boolean {
  const workMode = role.workMode?.trim().toLowerCase();
  return remoteEntry || workMode === 'remote' || workMode === 'distributed';
}

/**
 * The matched roles the location filter keeps, in their order: with the filter off, all of them; on, a role with a
 * shared place, a remote role, or a role with no location (unknown is kept). The match order is total (score, then
 * newest, then uid), so filtering the ranked list gives the same list as filtering before the ranking.
 */
export function applyLocationFilter<T extends Pick<J3CandidateRole, 'location' | 'workMode'>>(
  roles: T[],
  filter: J3LocationFilter
): T[] {
  if (!filter.applied) return roles;
  const shared = new Set(filter.locations);
  return roles.filter((role) => {
    const { places, remote } = roleLocations(role.location);
    return isRemoteRole(role, remote) || !places.size || [...places].some((place) => shared.has(place));
  });
}

/**
 * The `location` values of the "See all new roles" board filter, when the location filter is on: each matched role's
 * stored entries that are a shared place or remote, as stored (the board filters on exact values), most roles first.
 * Null when the filter is off, or when the board filter would hide a matched role (no location, or remote by work
 * mode only), or a value has the board's separator `|`: the link then has no location.
 */
export function boardLocations(
  roles: Array<Pick<J3CandidateRole, 'location'>>,
  sharedLocations: readonly string[]
): string[] | null {
  if (!sharedLocations.length) return null;
  const shared = new Set(sharedLocations);
  const counts = new Map<string, number>();
  for (const role of roles) {
    const values = role.location.filter((entry) => {
      const key = locationKey(entry);
      return key && (shared.has(key) || isRemoteLocation(key));
    });
    if (!values.length || values.some((value) => value.includes('|'))) return null;
    for (const value of new Set(values)) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
    .map(([value]) => value);
}
