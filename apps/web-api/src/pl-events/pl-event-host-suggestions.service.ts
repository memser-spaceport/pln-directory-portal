import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PLEventHostSuggestion, ResponsePLEventHostSuggestions } from 'libs/contracts/src/schema/pl-event-body';
import { PrismaService } from '../shared/prisma.service';
import {
  HostMatchDb,
  HostMatcher,
  likeLiteral,
  matchOf,
  VISIBLE_TEAM_WHERE,
  visibleMemberWhere,
} from './pl-event-host-match';

/**
 * LAB-3655: members and teams the submit form suggests while a host or co-host name is typed. Hosts stay free-text
 * names; a suggestion only puts the directory name in the field, and LAB-3637 links that name on read.
 */

/** At most this many suggestions, members and teams together. */
export const HOST_SUGGESTIONS_LIMIT = 8;
/** A shorter query (after trimming) gets no suggestions and no query. */
export const HOST_QUERY_MIN_LENGTH = 2;
/** A longer query is refused (400). */
export const HOST_QUERY_MAX_LENGTH = 100;

/**
 * Rows read per kind and per group. More than the limit, so that suggestions dropped by the match check below still
 * leave room: the first 8 of a group are right as long as no more than 4 of its fetched rows are dropped.
 */
const FETCH_PER_GROUP = 12;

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
export type HostSuggestionsDb = HostMatchDb;

type MemberRow = {
  uid: string;
  name: string;
  image: { url: string } | null;
  teamMemberRoles: Array<{ team: { name: string } | null }>;
};
type TeamRow = { uid: string; name: string; logo: { url: string } | null };

/**
 * Up to 8 suggestions for a trimmed query of 2 to 100 characters (the controller checks the length).
 *
 * Population: the members and teams `HostMatcher` matches (visible members, live public teams). Match: the name
 * contains the query, ignoring case; the query goes through `likeLiteral`, so `%`, `_` and `\` match only themselves.
 * Order: names that start with the query, then names where a word starts with it, then the rest; alphabetical, ignoring
 * case, inside each group; members and teams mixed.
 *
 * Each group is its own query per kind (six in parallel), so names that only contain the query cannot crowd out the
 * names that start with it. Then every candidate's name goes through `HostMatcher.resolve` (two more queries), and a
 * candidate whose name would not match itself is dropped: two visible members or teams with that name, or a name
 * stored with stray spaces. So any suggestion, saved as a host, links to the same member or team.
 */
export async function suggestHosts(db: HostSuggestionsDb, query: string): Promise<ResponsePLEventHostSuggestions> {
  const pattern = likeLiteral(query);
  const nameFilters: Prisma.StringFilter[] = [
    { startsWith: pattern, mode: 'insensitive' },
    { contains: ` ${pattern}`, mode: 'insensitive' },
    { contains: pattern, mode: 'insensitive' },
  ];

  const [memberGroups, teamGroups] = await Promise.all([
    Promise.all(
      nameFilters.map(
        (name) =>
          db.member.findMany({
            where: { AND: [visibleMemberWhere(), { name }] },
            select: {
              uid: true,
              name: true,
              image: { select: { url: true } },
              teamMemberRoles: {
                where: { mainTeam: true, team: VISIBLE_TEAM_WHERE },
                select: { team: { select: { name: true } } },
                take: 1,
              },
            },
            orderBy: { name: 'asc' },
            take: FETCH_PER_GROUP,
          }) as Promise<MemberRow[]>
      )
    ),
    Promise.all(
      nameFilters.map(
        (name) =>
          db.team.findMany({
            where: { AND: [VISIBLE_TEAM_WHERE, { name }] },
            select: { uid: true, name: true, logo: { select: { url: true } } },
            orderBy: { name: 'asc' },
            take: FETCH_PER_GROUP,
          }) as Promise<TeamRow[]>
      )
    ),
  ]);

  // One candidate per member or team, however many groups returned it.
  const candidates = new Map<string, PLEventHostSuggestion>();
  for (const row of memberGroups.flat()) {
    candidates.set(`member:${row.uid}`, {
      kind: 'member',
      uid: row.uid,
      name: row.name,
      image: row.image?.url ?? null,
      team: row.teamMemberRoles[0]?.team?.name ?? null,
    });
  }
  for (const row of teamGroups.flat()) {
    candidates.set(`team:${row.uid}`, {
      kind: 'team',
      uid: row.uid,
      name: row.name,
      image: row.logo?.url ?? null,
      team: null,
    });
  }
  if (!candidates.size) return { items: [] };

  const matches = await HostMatcher.resolve(
    db,
    [...candidates.values()].map((candidate) => candidate.name)
  );
  const queryLower = query.toLowerCase();
  const items = [...candidates.values()]
    .filter((candidate) => {
      const match = matchOf(matches, candidate.name);
      return match?.kind === candidate.kind && match.uid === candidate.uid;
    })
    .map((candidate) => ({ candidate, group: hostSuggestionGroup(candidate.name, queryLower) }))
    .sort(
      (a, b) =>
        a.group - b.group ||
        a.candidate.name.toLowerCase().localeCompare(b.candidate.name.toLowerCase(), 'en') ||
        a.candidate.kind.localeCompare(b.candidate.kind) ||
        a.candidate.uid.localeCompare(b.candidate.uid)
    )
    .slice(0, HOST_SUGGESTIONS_LIMIT)
    .map(({ candidate }) => candidate);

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
