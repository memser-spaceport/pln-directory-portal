import type { Prisma } from '@prisma/client';
import type { PLEventHostLink, PLEventHostMatch } from 'libs/contracts/src/schema/pl-event-details';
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
 *
 * LAB-3655: a host or co-host picked from the submit form's suggestions has a saved link (`{ kind, uid }`, stored in
 * `privateDetails` with the name it was saved for). Such a row matches its linked member or team while that one is
 * visible, whatever the name rule says, and matches nobody while it is hidden or gone: no fallback to the name. Rows
 * with no saved link use the name rule.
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

export type HostLink = PLEventHostLink;

/** A host or co-host to match: its name, and its saved link if it has one (LAB-3655). */
export type HostRef = { name: string | null | undefined; link?: HostLink | null };

/** `member:<uid>` or `team:<uid>`. */
export function hostLinkKey(link: HostLink): string {
  return `${link.kind}:${link.uid}`;
}

/** A stored link as it was written (`{ kind, uid }`, extra keys ignored), or null for anything else. */
export function readHostLink(value: unknown): HostLink | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { kind, uid } = value as Record<string, unknown>;
  if ((kind !== 'member' && kind !== 'team') || typeof uid !== 'string' || !uid) return null;
  return { kind, uid };
}

/**
 * The result of `HostMatcher.resolve`: matches of names by key (`hostKey`), and of saved links by `hostLinkKey` (only
 * the visible ones). Read one with `matchOf`.
 */
export type HostMatches = {
  byName: Map<string, PLEventHostMatch>;
  byLink: Map<string, NonNullable<PLEventHostMatch>>;
};

function asRef(ref: HostRef | string | null | undefined): HostRef {
  return typeof ref === 'object' && ref !== null ? ref : { name: ref };
}

/**
 * The match of a host or co-host in a result of `HostMatcher.resolve`. A row with a saved link gets its linked member
 * or team while visible, else null, never the name's match. A row with no link gets the name's match. Null when there
 * is none or the row was not looked up.
 */
export function matchOf(matches: HostMatches | undefined, ref: HostRef | string | null | undefined): PLEventHostMatch {
  const { name, link } = asRef(ref);
  if (link) return matches?.byLink.get(hostLinkKey(link)) ?? null;
  const key = hostKey(name);
  return key ? matches?.byName.get(key) ?? null : null;
}

/** The saved link of a row as the event read returns it: `{ kind, uid }` while that member or team is visible, else null. */
export function linkOf(matches: HostMatches | undefined, ref: HostRef | null | undefined): HostLink | null {
  const link = ref?.link;
  if (!link || !matches?.byLink.has(hostLinkKey(link))) return null;
  return { kind: link.kind, uid: link.uid };
}

/** The host and co-host names of an event's details, with no links. Sponsors are not matched. */
export function hostNamesOf(details: { host: { name: string } | null; coHosts: Array<{ name: string }> }): string[] {
  return [details.host?.name ?? '', ...details.coHosts.map((coHost) => coHost.name)];
}

/** The saved links of an event, read from `privateDetails` (LAB-3655). */
export type StoredHostLinks = {
  host: (HostLink & { name: string }) | null;
  coHosts: Array<{ name: string; link: HostLink | null }>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The links `privateDetails` holds: `hostLink` (with the name it was saved for) and `coHosts[].link`. */
export function readStoredHostLinks(privateDetails: unknown): StoredHostLinks {
  if (!isPlainObject(privateDetails)) return { host: null, coHosts: [] };
  const host = isPlainObject(privateDetails.hostLink) ? privateDetails.hostLink : null;
  const hostLink = readHostLink(host);
  const hostName = typeof host?.name === 'string' ? host.name : '';
  return {
    host: hostLink && hostKey(hostName) ? { ...hostLink, name: hostName } : null,
    coHosts: Array.isArray(privateDetails.coHosts)
      ? privateDetails.coHosts
          .filter(isPlainObject)
          .map((row) => ({ name: typeof row.name === 'string' ? row.name : '', link: readHostLink(row.link) }))
      : [],
  };
}

/**
 * The saved link of the co-host at `index` named `name`: the stored row at the same place when it has the same name
 * (trimmed, ignoring case), else the first stored row of that name. Null when no stored row has the name.
 */
export function storedCoHostLink(
  stored: Array<{ name: string; link: HostLink | null }>,
  name: string | null | undefined,
  index: number
): HostLink | null {
  const key = hostKey(name);
  if (!key) return null;
  const row = hostKey(stored[index]?.name) === key ? stored[index] : stored.find((item) => hostKey(item.name) === key);
  return row?.link ?? null;
}

/**
 * The host and the co-hosts of an event to match, each with its saved link. A saved host link counts only while the
 * host name is still the name it was saved for (trimmed, ignoring case): a sync or a write that changed the name
 * without the write path leaves an old link that no longer applies.
 */
export function eventHostRefs(
  details: { host: { name: string } | null; coHosts: Array<{ name: string }> },
  privateDetails: unknown
): { host: HostRef | null; coHosts: HostRef[] } {
  const stored = readStoredHostLinks(privateDetails);
  const hostName = details.host?.name;
  const hostLink = stored.host && hostKey(stored.host.name) === hostKey(hostName) ? stored.host : null;
  return {
    host: details.host
      ? { name: details.host.name, link: hostLink ? { kind: hostLink.kind, uid: hostLink.uid } : null }
      : null,
    coHosts: details.coHosts.map((coHost, index) => ({
      name: coHost.name,
      link: storedCoHostLink(stored.coHosts, coHost.name, index),
    })),
  };
}

/** Every row of `eventHostRefs`, for `HostMatcher.resolve`. */
export function hostRefsList(refs: { host: HostRef | null; coHosts: HostRef[] }): HostRef[] {
  return [...(refs.host ? [refs.host] : []), ...refs.coHosts];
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
   * The matches of every host and co-host, in one members query and one teams query whatever the number of rows. No
   * query when there is nothing to look up. Call it once per response.
   *
   * A row with a saved link is looked up by its uid (visible only) and not by its name; a row with no link by its name.
   * Both go in the same query of each kind. The SQL only narrows the rows: `pickHostMatch` decides on the trimmed,
   * lower-case names in code, so how Prisma compiles `equals` with `mode: 'insensitive'` does not change the result (a
   * row it returns for another name, or for a link, is dropped). That is `ILIKE`, so the key goes in through
   * `likeLiteral`. A name stored in the directory with stray spaces is not found by name.
   */
  async resolve(db: HostMatchDb, rows: Iterable<HostRef | string | null | undefined>): Promise<HostMatches> {
    const refs = [...rows].map(asRef);
    const keys = [
      ...new Set(
        refs
          .filter((ref) => !ref.link)
          .map((ref) => hostKey(ref.name))
          .filter((key): key is string => !!key)
      ),
    ];
    const linked = (kind: HostLink['kind']) => [
      ...new Set(refs.flatMap((ref) => (ref.link?.kind === kind ? [ref.link.uid] : []))),
    ];
    const memberUids = linked('member');
    const teamUids = linked('team');
    const matches: HostMatches = { byName: new Map(), byLink: new Map() };

    const nameIn = keys.map((key) => ({ name: { equals: likeLiteral(key), mode: 'insensitive' as const } }));
    const [members, teams] = (await Promise.all([
      keys.length || memberUids.length
        ? db.member.findMany({
            where: {
              AND: [
                visibleMemberWhere(),
                { OR: [...nameIn, ...(memberUids.length ? [{ uid: { in: memberUids } }] : [])] },
              ],
            },
            select: { uid: true, name: true, image: { select: { url: true } } },
          })
        : [],
      keys.length || teamUids.length
        ? db.team.findMany({
            where: {
              AND: [VISIBLE_TEAM_WHERE, { OR: [...nameIn, ...(teamUids.length ? [{ uid: { in: teamUids } }] : [])] }],
            },
            select: { uid: true, name: true, logo: { select: { url: true } } },
          })
        : [],
    ])) as [HostMemberRow[], HostTeamRow[]];

    for (const key of keys) matches.byName.set(key, pickHostMatch(key, members, teams));
    for (const row of members) {
      if (memberUids.includes(row.uid)) {
        matches.byLink.set(`member:${row.uid}`, { kind: 'member', uid: row.uid, image: row.image?.url ?? null });
      }
    }
    for (const row of teams) {
      if (teamUids.includes(row.uid)) {
        matches.byLink.set(`team:${row.uid}`, { kind: 'team', uid: row.uid, image: row.logo?.url ?? null });
      }
    }
    return matches;
  },

  /**
   * LAB-3655, on save: the directory names of the sent links whose member or team exists and is visible, by
   * `hostLinkKey`. One query per kind that has a link; none when nothing was sent. A link missing here is not saved.
   */
  async visibleLinkNames(db: HostMatchDb, links: Iterable<HostLink | null | undefined>): Promise<Map<string, string>> {
    const sent = [...links].filter((link): link is HostLink => !!link);
    const uidsOf = (kind: HostLink['kind']) => [
      ...new Set(sent.filter((link) => link.kind === kind).map((link) => link.uid)),
    ];
    const memberUids = uidsOf('member');
    const teamUids = uidsOf('team');
    const [members, teams] = (await Promise.all([
      memberUids.length
        ? db.member.findMany({
            where: { AND: [visibleMemberWhere(), { uid: { in: memberUids } }] },
            select: { uid: true, name: true },
          })
        : [],
      teamUids.length
        ? db.team.findMany({
            where: { AND: [VISIBLE_TEAM_WHERE, { uid: { in: teamUids } }] },
            select: { uid: true, name: true },
          })
        : [],
    ])) as [Array<{ uid: string; name: string }>, Array<{ uid: string; name: string }>];
    return new Map([
      ...members.map((row): [string, string] => [`member:${row.uid}`, row.name]),
      ...teams.map((row): [string, string] => [`team:${row.uid}`, row.name]),
    ]);
  },
};
