import { hasJobTextMatch, tokenizeJobMatchText } from '../job-openings/job-openings-for-you-match';
import { J3_MAX_TOPICS } from './new-roles-email.constants';

/**
 * J3 matching (LAB-3505), pure so it is tested without a database. "Roles like the ones you viewed" uses the For You
 * text match (`job-openings-for-you-match.ts`, LAB-2489's structured-field match): the words of the roles the member
 * saved, marked interest in or applied to, against each new role's title, category, department and seniority.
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

/**
 * A candidate's words, worked out once per row: a run matches the same rows against every member. Keyed by the row
 * object, so the cache goes with the run's role list.
 */
const candidateTokenCache = new WeakMap<J3CandidateRole, Set<string>>();
function candidateTokens(role: J3CandidateRole): Set<string> {
  let tokens = candidateTokenCache.get(role);
  if (!tokens) {
    tokens = tokenizeJobMatchText([role.roleTitle, role.roleCategory, role.department, role.seniority]);
    candidateTokenCache.set(role, tokens);
  }
  return tokens;
}

/**
 * The new roles like the signal roles, newest first: published after `since`, matching the words of a signal role,
 * and not a role the member applied to or already has as a signal, nor a role of one of the member's own teams.
 */
export function matchNewRoles<T extends J3CandidateRole>(args: {
  signals: J3Signal[];
  candidates: T[];
  since: Date;
  appliedRoleUids: ReadonlySet<string>;
  ownTeamUids: ReadonlySet<string>;
}): T[] {
  const signalTokens = tokenizeJobMatchText(
    args.signals.flatMap((signal) => [signal.role.roleTitle, signal.role.roleCategory, signal.role.department])
  );
  if (!signalTokens.size) return [];
  const signalRoleUids = new Set(args.signals.map((signal) => signal.role.uid));
  return args.candidates
    .filter((role) => {
      if (!role.publishedAt || role.publishedAt.getTime() <= args.since.getTime()) return false;
      if (!role.team || !role.teamUid || args.ownTeamUids.has(role.teamUid)) return false;
      if (args.appliedRoleUids.has(role.uid) || signalRoleUids.has(role.uid)) return false;
      return hasJobTextMatch(signalTokens, candidateTokens(role));
    })
    .sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0) || a.uid.localeCompare(b.uid));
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
 * The categories of the "See all new roles" board filter: every distinct category of the matched roles, most roles
 * first. Null when a matched role has no category, because the filter would hide it; the link is then unfiltered.
 */
export function boardCategories(roles: Array<Pick<MatchFields, 'roleCategory'>>): string[] | null {
  const counts = new Map<string, number>();
  for (const role of roles) {
    // The stored value as is: the board filters on exact `roleCategory` values.
    const category = role.roleCategory;
    if (!category?.trim()) return null;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
    .map(([c]) => c);
}
