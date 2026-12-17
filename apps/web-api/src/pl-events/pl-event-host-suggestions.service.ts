import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PLEventHostSuggestion, ResponsePLEventHostSuggestions } from 'libs/contracts/src/schema/pl-event-body';
import { PrismaService } from '../shared/prisma.service';
import { EVENTS_PLACEHOLDER_TEAM_UID } from './pl-event-contributors';
import { HostMatchDb, likeLiteral, VISIBLE_TEAM_WHERE, visibleMemberWhere } from './pl-event-host-match';

/**
 * LAB-3655: members and teams the submit form suggests while a host or co-host name is typed. The form puts the
 * directory name in the field and sends the pick as the row's link (`hostLink`, `coHosts[].link`), so a pick stays
 * linked to that member or team by uid, also when another member or team has the same name. A typed name with no pick
 * still matches by name on read (LAB-3637).
 */

/** At most this many suggestions, members and teams together. */
export const HOST_SUGGESTIONS_LIMIT = 8;
/** A shorter query (after trimming) gets no suggestions and no query. */
export const HOST_QUERY_MIN_LENGTH = 2;
/** A longer query is refused (400). */
export const HOST_QUERY_MAX_LENGTH = 100;

/**
 * Rows read per kind and per group. The first 8 of a group would do; the extra rows are slack for the database's own
 * name order, which may differ from the A to Z order in code (collation) at the edge.
 */
const FETCH_PER_GROUP = 12;

/** The teams a suggestion may show, as itself or as a main team: the visible ones, without the placeholder "--". */
const SUGGESTABLE_TEAM_WHERE: Prisma.TeamWhereInput = {
  AND: [VISIBLE_TEAM_WHERE, { uid: { not: EVENTS_PLACEHOLDER_TEAM_UID } }],
};

/** The length of a query in characters (code points), not UTF-16 units. */
export function hostQueryLength(text: string): number {
  return [...text].length;
}

/** Ranking groups: the name starts with the query, a word inside it does, or it contains it elsewhere. */
export enum HostSuggestionGroup {
  Starts = 0,
  WordStarts = 1,
  Contains = 2,
}

/** The group of a name the database returned for `queryLower`. */
export function hostSuggestionGroup(name: string, queryLower: string): HostSuggestionGroup {
  const lower = name.toLowerCase();
  if (lower.startsWith(queryLower)) return HostSuggestionGroup.Starts;
  if (lower.includes(` ${queryLower}`)) return HostSuggestionGroup.WordStarts;
  return HostSuggestionGroup.Contains;
}

/** The Prisma client, or the in-memory one of the specs. */
export type HostSuggestionsDb = HostMatchDb & {
  teamMemberRole: { findMany(args: Prisma.TeamMemberRoleFindManyArgs): Promise<unknown[]> };
};

type MemberNameRow = { uid: string; name: string; image: { url: string } | null };
type TeamNameRow = { uid: string; name: string; logo: { url: string } | null };
type MainRoleRow = { memberUid: string; team: { name: string } };

/**
 * One kind's rows for the three name filters. The plain "contains" query goes first: when it returns fewer rows than it
 * may, it already holds every match, so the "starts with" and "word starts with" queries would add nothing.
 */
async function readNameRows<Row>(
  query: (name: Prisma.StringFilter) => Promise<unknown[]>,
  pattern: string
): Promise<Row[]> {
  const contains = (await query({ contains: pattern, mode: 'insensitive' })) as Row[];
  if (contains.length < FETCH_PER_GROUP) return contains;
  const ranked = await Promise.all([
    query({ startsWith: pattern, mode: 'insensitive' }),
    query({ contains: ` ${pattern}`, mode: 'insensitive' }),
  ]);
  return [...contains, ...(ranked.flat() as Row[])];
}

/** The main team name of each of these members: a current role (no end date, or one not passed) on a visible team. */
async function mainTeamNames(db: HostSuggestionsDb, memberUids: string[]): Promise<Map<string, string>> {
  if (!memberUids.length) return new Map();
  const rows = (await db.teamMemberRole.findMany({
    where: {
      memberUid: { in: memberUids },
      mainTeam: true,
      OR: [{ endDate: null }, { endDate: { gte: new Date() } }],
      team: SUGGESTABLE_TEAM_WHERE,
    },
    select: { memberUid: true, team: { select: { name: true } } },
  })) as MainRoleRow[];
  return new Map(rows.map((row) => [row.memberUid, row.team.name]));
}

/**
 * Up to 8 suggestions for a trimmed query of 2 to 100 characters (the controller checks the length).
 *
 * Population: the members and teams `HostMatcher` matches (visible members, live public teams), without the events
 * app's placeholder team. Match: the name contains the query, ignoring case; the query goes through `likeLiteral`,
 * so `%`, `_` and `\` match only themselves.
 * Order: names that start with the query, then names where a word starts with it, then the rest; alphabetical, ignoring
 * case, inside each group; members and teams mixed.
 *
 * Each group is its own query per kind, so names that only contain the query cannot crowd out the names that start
 * with it; the two ranked queries run only when "contains" alone filled its rows (`readNameRows`). Namesakes (two
 * members, or a member and a team, with one name) are all suggested: the member's `team` tells them apart, and the pick
 * is saved by uid. The main team is read only for the members that are returned.
 */
export async function suggestHosts(db: HostSuggestionsDb, query: string): Promise<ResponsePLEventHostSuggestions> {
  const pattern = likeLiteral(query);

  const [members, teams] = await Promise.all([
    readNameRows<MemberNameRow>(
      (name) =>
        db.member.findMany({
          where: { AND: [visibleMemberWhere(), { name }] },
          select: { uid: true, name: true, image: { select: { url: true } } },
          orderBy: { name: 'asc' },
          take: FETCH_PER_GROUP,
        }),
      pattern
    ),
    readNameRows<TeamNameRow>(
      (name) =>
        db.team.findMany({
          where: { AND: [SUGGESTABLE_TEAM_WHERE, { name }] },
          select: { uid: true, name: true, logo: { select: { url: true } } },
          orderBy: { name: 'asc' },
          take: FETCH_PER_GROUP,
        }),
      pattern
    ),
  ]);

  // One candidate per member or team, however many groups returned it.
  type Candidate = Pick<PLEventHostSuggestion, 'kind' | 'uid' | 'name' | 'image'>;
  const candidates = new Map<string, Candidate>();
  for (const { uid, name, image } of members) {
    candidates.set(`member:${uid}`, { kind: 'member', uid, name, image: image?.url ?? null });
  }
  for (const { uid, name, logo } of teams) {
    candidates.set(`team:${uid}`, { kind: 'team', uid, name, image: logo?.url ?? null });
  }

  const queryLower = query.toLowerCase();
  const winners = [...candidates.values()]
    .map((candidate) => ({ candidate, group: hostSuggestionGroup(candidate.name, queryLower) }))
    .sort(
      (a, b) =>
        a.group - b.group ||
        a.candidate.name.toLowerCase().localeCompare(b.candidate.name.toLowerCase(), 'en') ||
        a.candidate.kind.localeCompare(b.candidate.kind) ||
        a.candidate.uid.localeCompare(b.candidate.uid)
    )
    .slice(0, HOST_SUGGESTIONS_LIMIT);

  const teamNames = await mainTeamNames(
    db,
    winners.filter(({ candidate }) => candidate.kind === 'member').map(({ candidate }) => candidate.uid)
  );
  const items = winners.map(({ candidate }) => ({
    ...candidate,
    team: candidate.kind === 'member' ? teamNames.get(candidate.uid) ?? null : null,
  }));

  return { items };
}

@Injectable()
export class PLEventHostSuggestionsService {
  constructor(private readonly prisma: PrismaService) {}

  /** See `suggestHosts`. */
  suggest(query: string): Promise<ResponsePLEventHostSuggestions> {
    return suggestHosts(this.prisma, query);
  }
}
