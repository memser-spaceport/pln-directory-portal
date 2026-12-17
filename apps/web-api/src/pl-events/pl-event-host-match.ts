import type { Prisma } from '@prisma/client';
import type { PLEventHostMatch } from 'libs/contracts/src/schema/pl-event-details';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../teams/team-public-visibility';
import { LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';

/**
 * LAB-3637: which directory member or team an event's host or co-host name is. Worked out on every read, so old events,
 * new events and events synced from the PL events app behave the same.
 *
 * The rule: a name matches when, after trimming and ignoring case, it equals the name of exactly one visible member or
 * team. No nicknames, no fuzzy match. Zero hits, or two or more (two members, or a member and a team), give no match.
 * Hidden members and teams never match and do not count toward "two or more", so a deleted duplicate team does not
 * unlink the live one. The rule is the same for every viewer.
 */

/** The key a name is compared on: trimmed, lower case. Null for a missing or blank name. */
export function hostKey(name: string | null | undefined): string | null {
  const key = (name ?? '').trim().toLowerCase();
  return key || null;
}

export type HostMemberRow = { uid: string; name: string; image: { url: string } | null };
export type HostTeamRow = { uid: string; name: string; logo: { url: string } | null };

/** The match of one key among the rows the database returned. The rows may hold more than the key's own hits. */
export function pickHostMatch(key: string, members: HostMemberRow[], teams: HostTeamRow[]): PLEventHostMatch {
  const memberHits = members.filter((row) => hostKey(row.name) === key);
  const teamHits = teams.filter((row) => hostKey(row.name) === key);
  if (memberHits.length + teamHits.length !== 1) return null;
  if (memberHits.length) {
    return { kind: 'member', uid: memberHits[0].uid, image: memberHits[0].image?.url ?? null };
  }
  return { kind: 'team', uid: teamHits[0].uid, image: teamHits[0].logo?.url ?? null };
}

/**
 * `text` as a LIKE pattern that matches only itself: `\`, `%` and `_` are escaped with a backslash, Postgres' default
 * LIKE escape. Prisma 4.4 sends `equals` with `mode: 'insensitive'` as `ILIKE $1` with the value bound unescaped, so
 * a name ending in `\` would fail the query ("LIKE pattern must not end with escape character") and `%` or `_` would
 * read rows of other names.
 */
export function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Matches by key (`hostKey`). Read one with `matchOf`. */
export type HostMatches = Map<string, PLEventHostMatch>;

/** The match of a name in a result of `HostMatcher.resolve`; null when the name has none or was not looked up. */
export function matchOf(matches: HostMatches | undefined, name: string | null | undefined): PLEventHostMatch {
  const key = hostKey(name);
  return key ? matches?.get(key) ?? null : null;
}

/** The host and co-host names of an event's details, for `HostMatcher.resolve`. Sponsors are not matched. */
export function hostNamesOf(details: { host: { name: string } | null; coHosts: Array<{ name: string }> }): string[] {
  return [details.host?.name ?? '', ...details.coHosts.map((coHost) => coHost.name)];
}

/** The Prisma client or a transaction client. Only the two reads the matcher makes. */
export type HostMatchDb = {
  member: { findMany(args: Prisma.MemberFindManyArgs): Promise<unknown[]> };
  team: { findMany(args: Prisma.TeamFindManyArgs): Promise<unknown[]> };
};

/**
 * Members anyone can open: not deleted, and approved, or holding `member.profile.visible` and not rejected. The host
 * suggestions of the submit form (LAB-3655) read the same members.
 */
export function visibleMemberWhere(): Prisma.MemberWhereInput {
  return { AND: [{ deletedAt: null }, directoryVisibleMemberWhere()] };
}

/** Teams anyone can open: not deleted (`INACTIVE`) and not `L0`. The host suggestions (LAB-3655) read the same teams. */
export const VISIBLE_TEAM_WHERE: Prisma.TeamWhereInput = { AND: [LIVE_TEAM_WHERE, PUBLICLY_VISIBLE_TEAM_WHERE] };

export const HostMatcher = {
  /**
   * The matches of every name, keyed by `hostKey`, in one members query and one teams query whatever the number of
   * names. No query when there is no name. Call it once per response.
   *
   * The SQL only narrows the rows: `pickHostMatch` decides on the trimmed, lower-case names in code, so how Prisma
   * compiles `equals` with `mode: 'insensitive'` does not change the result (a row it returns for another name is
   * dropped). That is `ILIKE`, so the key goes in through `likeLiteral`. A name stored in the directory with stray
   * spaces is not found.
   */
  async resolve(db: HostMatchDb, names: Iterable<string | null | undefined>): Promise<HostMatches> {
    const keys = [...new Set([...names].map(hostKey).filter((key): key is string => !!key))];
    const matches: HostMatches = new Map();
    if (!keys.length) return matches;

    const nameIn = keys.map((key) => ({ name: { equals: likeLiteral(key), mode: 'insensitive' as const } }));
    const [members, teams] = (await Promise.all([
      db.member.findMany({
        where: { AND: [visibleMemberWhere(), { OR: nameIn }] },
        select: { uid: true, name: true, image: { select: { url: true } } },
      }),
      db.team.findMany({
        where: { AND: [VISIBLE_TEAM_WHERE, { OR: nameIn }] },
        select: { uid: true, name: true, logo: { select: { url: true } } },
      }),
    ])) as [HostMemberRow[], HostTeamRow[]];

    for (const key of keys) matches.set(key, pickHostMatch(key, members, teams));
    return matches;
  },
};
