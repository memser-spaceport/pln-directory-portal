import type { Prisma } from '@prisma/client';
import type { PLEventHostLink, PLEventHostMatch } from 'libs/contracts/src/schema/pl-event-details';
import { directoryVisibleMemberWhere, SHOWS_EMAIL_MEMBER_WHERE } from '../members/member-visibility';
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
 *
 * LAB-3755: a row can have an email match. It is decided once, when the event is saved, because only then is it known
 * who typed the email and whether they may look it up (`HostMatcher.matchEmails`). By decision the email settles only
 * what the name leaves open: when the name is exactly one other member or team at the save, no email match is stored.
 * `privateDetails` keeps the result (`emailMatch`), and a read uses it before the name while that member or team is
 * visible, so the host shown is the one linked and going. A read never looks at an email.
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

/** A host or co-host to match: its name, its saved link (LAB-3655) and its stored email match (LAB-3755), if any. */
export type HostRef = { name: string | null | undefined; link?: HostLink | null; emailMatch?: HostLink | null };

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

/** The key an email is compared on: trimmed, lower case, without `mailto:`. Null for a missing or blank email. */
export function emailKey(email: string | null | undefined): string | null {
  const key = (email ?? '')
    .trim()
    .toLowerCase()
    .replace(/^mailto:/, '')
    .trim();
  return key || null;
}

/** Words many names have. Sharing one says nothing about whose name it is. */
const FILLER_WORDS = new Set('the and of a an for foundation labs lab network dao protocol inc ltd team'.split(' '));

/** Lower case, without accents. */
function plainName(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** The words of a team or host name, split on anything that is not a letter or a digit. */
function wordsOf(name: string): string[] {
  // One letter is an initial ("Jane D."), not a word two names can share.
  return plainName(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => [...word].length > 1);
}

/**
 * Whether the typed host name shares a word with the name of the team whose email was typed. It keeps a person typed
 * with a team's mailbox on their own name. Filler words ("the", "labs") do not count.
 * - The same word in both counts.
 * - The start of a word counts when it is all that was typed, has 3 or more letters, and starts the first word of the
 *   team name ("Proto" and "Protofire Guild").
 * - A team name of filler words only ("Protocol Labs") counts when the typed name has all of them.
 */
export function sharesWord(typedName: string, teamName: string): boolean {
  const typed = wordsOf(typedName);
  const directory = wordsOf(teamName);
  const telling = directory.filter((word) => !FILLER_WORDS.has(word));
  if (!telling.length) return directory.length > 0 && directory.every((word) => typed.includes(word));
  if (telling.some((word) => typed.includes(word))) return true;
  const [only, ...others] = typed;
  return !!only && !others.length && !FILLER_WORDS.has(only) && [...only].length >= 3 && directory[0].startsWith(only);
}

/** Words a typed person's name may have on top of the profile name. */
const NAME_TITLES = new Set('dr prof mr mrs ms jr sr ii iii phd'.split(' '));

/** The words of a person's name, split on spaces and hyphens; dots and other marks are dropped ("D." is "d"). */
function personWordsOf(name: string): string[] {
  return plainName(name)
    .split(/[\s\p{Pd}]+/u)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word);
}

const isInitial = (word: string) => [...word].length === 1;

/**
 * Whether the typed host name can be the name of the member whose email was typed. Stricter than `sharesWord`: a wrong
 * match marks a person as going, and an organisation is often typed with a person's email.
 * - The last words are equal ("Bob Smith" and "Robert Smith"); an initial or a title there says nothing.
 * - Or every word of the shorter name fits its own word of the longer one, in any order: the same word, or a typed
 *   single letter that starts it ("Jane", "Jane D." and "Doe" fit "Jane Doe"). When the typed name is the longer one,
 *   the rest of it may be titles only ("Dr Jane Doe", not "Jane Doe Studio").
 */
export function fitsMemberName(typedName: string, memberName: string): boolean {
  const typed = personWordsOf(typedName);
  const member = personWordsOf(memberName);
  if (!typed.length || !member.length) return false;

  const last = typed[typed.length - 1];
  if (last === member[member.length - 1] && !isInitial(last) && !NAME_TITLES.has(last)) return true;

  const typedIsLonger = typed.length > member.length;
  // Initials and titles alone ("J. D.") are not a name.
  if (!typed.some((word) => !isInitial(word) && !NAME_TITLES.has(word))) return false;
  const rest = typedIsLonger ? [...typed] : [...member];
  const take = (word: string, fits: (word: string, other: string) => boolean) => {
    const index = rest.findIndex((other) => fits(word, other));
    if (index >= 0) rest.splice(index, 1);
    return index >= 0;
  };
  // Equal words first, so that an initial does not take the word another one needs.
  const unequal = (typedIsLonger ? member : typed).filter((word) => !take(word, (a, b) => a === b));
  // Only a typed letter stands for a word: the "L." of a member "Morgan L." does not fit the "Labs" of "Morgan Labs".
  const fitsInitial = (word: string, other: string) => {
    const [typedWord, memberWord] = typedIsLonger ? [other, word] : [word, other];
    return isInitial(typedWord) && memberWord.startsWith(typedWord);
  };
  if (!unequal.every((word) => take(word, fitsInitial))) return false;
  return !typedIsLonger || rest.every((word) => NAME_TITLES.has(word));
}

/** A host or co-host row whose email is to be looked up on save (LAB-3755). */
export type HostEmailRow = { name: string; email: string };

/** The key of a row in the result of `HostMatcher.matchEmails`. */
export function hostEmailRowKey(row: HostEmailRow): string {
  return JSON.stringify([hostKey(row.name), emailKey(row.email)]);
}

/**
 * Which members a person may find by email. Teams need no right: their contact email is public.
 * - `all`: a directory admin.
 * - `shown`: members who show their email, for a caller with `member.contacts.read`, as in global search.
 * - `own`: only themselves.
 * - `none`: a partner key, which has no member behind it, or a submitter who is unknown or deleted.
 */
export type HostEmailRights = { members: 'all' } | { members: 'shown' | 'own'; ownUid: string } | { members: 'none' };

/** The members `rights` allows to find by email, or null when there are none. */
function findableMemberWhere(rights: HostEmailRights): Prisma.MemberWhereInput | null {
  switch (rights.members) {
    case 'all':
      return {};
    case 'shown':
      return { OR: [{ uid: rights.ownUid }, SHOWS_EMAIL_MEMBER_WHERE] };
    case 'own':
      return { uid: rights.ownUid };
    case 'none':
      return null;
  }
}

/**
 * The result of `HostMatcher.resolve`: matches of names by key (`hostKey`), and of saved links and stored email matches
 * by `hostLinkKey` (only the visible ones). Read one with `matchOf`.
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
 * or team while visible, else null, never the name's match. A row with no link gets its email match while that one is
 * visible (LAB-3755), else the name's match. Null when there is none or the row was not looked up.
 */
export function matchOf(matches: HostMatches | undefined, ref: HostRef | string | null | undefined): PLEventHostMatch {
  const { name, link, emailMatch } = asRef(ref);
  if (link) return matches?.byLink.get(hostLinkKey(link)) ?? null;
  const byEmail = emailMatch ? matches?.byLink.get(hostLinkKey(emailMatch)) : undefined;
  if (byEmail) return byEmail;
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

type NamedHostLink = HostLink & { name: string };
type StoredCoHost = { name: string; link: HostLink | null; emailMatch: HostLink | null };

/** The saved links (LAB-3655) and email matches (LAB-3755) of an event, read from `privateDetails`. */
export type StoredHostLinks = {
  host: NamedHostLink | null;
  hostEmailMatch: NamedHostLink | null;
  coHosts: StoredCoHost[];
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A stored link with the host name it was saved for, or null for anything else. */
function readNamedHostLink(value: unknown): NamedHostLink | null {
  const link = readHostLink(value);
  const name = isPlainObject(value) && typeof value.name === 'string' ? value.name : '';
  return link && hostKey(name) ? { ...link, name } : null;
}

/**
 * What `privateDetails` holds: `hostLink` and `hostEmailMatch` (each with the name it was saved for), and `link` and
 * `emailMatch` of each co-host.
 */
export function readStoredHostLinks(privateDetails: unknown): StoredHostLinks {
  if (!isPlainObject(privateDetails)) return { host: null, hostEmailMatch: null, coHosts: [] };
  return {
    host: readNamedHostLink(privateDetails.hostLink),
    hostEmailMatch: readNamedHostLink(privateDetails.hostEmailMatch),
    coHosts: Array.isArray(privateDetails.coHosts)
      ? privateDetails.coHosts.filter(isPlainObject).map((row) => ({
          name: typeof row.name === 'string' ? row.name : '',
          link: readHostLink(row.link),
          emailMatch: readHostLink(row.emailMatch),
        }))
      : [],
  };
}

/**
 * The stored row of the co-host at `index` named `name`: the row at the same place when it has the same name (trimmed,
 * ignoring case), else the first stored row of that name. Undefined when no stored row has the name.
 */
function storedCoHost(
  stored: StoredCoHost[],
  name: string | null | undefined,
  index: number
): StoredCoHost | undefined {
  const key = hostKey(name);
  if (!key) return undefined;
  return hostKey(stored[index]?.name) === key ? stored[index] : stored.find((item) => hostKey(item.name) === key);
}

/** `{ kind, uid }` of a stored host link while the host name is still the name it was saved for, else null. */
export function linkForName(link: NamedHostLink | null, name: string | null | undefined): HostLink | null {
  return link && hostKey(link.name) === hostKey(name) ? { kind: link.kind, uid: link.uid } : null;
}

/**
 * The host and the co-hosts of an event to match, each with its saved link and its stored email match. Those of the
 * host count only while the host name is still the name they were saved for (trimmed, ignoring case): a sync or a write
 * that changed the name without the write path leaves old ones that no longer apply.
 */
export function eventHostRefs(
  details: { host: { name: string } | null; coHosts: Array<{ name: string }> },
  privateDetails: unknown
): { host: HostRef | null; coHosts: HostRef[] } {
  const stored = readStoredHostLinks(privateDetails);
  const hostName = details.host?.name;
  return {
    host: details.host
      ? {
          name: details.host.name,
          link: linkForName(stored.host, hostName),
          emailMatch: linkForName(stored.hostEmailMatch, hostName),
        }
      : null,
    coHosts: details.coHosts.map((coHost, index) => {
      const row = storedCoHost(stored.coHosts, coHost.name, index);
      return { name: coHost.name, link: row?.link ?? null, emailMatch: row?.emailMatch ?? null };
    }),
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
   * A row with a saved link is looked up by its uid (visible only) and not by its name; a row with no link by its name,
   * and by the uid of its email match if it has one (LAB-3755). Both go in the same query of each kind. The SQL only
   * narrows the rows: `pickHostMatch` decides on the trimmed, lower-case names in code, so how Prisma compiles
   * `equals` with `mode: 'insensitive'` does not change the result (a row it returns for another name, or for a link,
   * is dropped). That is `ILIKE`, so the key goes in through `likeLiteral`. A name stored in the directory with stray
   * spaces is not found by name.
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
      ...new Set(
        refs.flatMap((ref) => {
          const link = ref.link ?? ref.emailMatch;
          return link?.kind === kind ? [link.uid] : [];
        })
      ),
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
   * LAB-3755, on save: the member or team each row's email belongs to, by `hostEmailRowKey`. A row is in the result only
   * when its email is the email of exactly one visible record, members (those every one of `rights` allows) and teams
   * counted together, and the typed name fits that record's name (`fitsMemberName`, `sharesWord`). A team's email is its
   * `contactMethod` when that is one email and nothing else; never its domain or its job emails.
   *
   * A name that is exactly one member or team wins over the email of another one: that row is not in the result.
   *
   * A member the caller may not find is left out of the query, so it does not count toward "two or more" either: the
   * result, and every answer built on it, is the same as when no member has that email.
   */
  async matchEmails(db: HostMatchDb, rows: HostEmailRow[], rights: HostEmailRights[]): Promise<Map<string, HostLink>> {
    const emails = [...new Set(rows.map((row) => emailKey(row.email)).filter((email): email is string => !!email))];
    if (!emails.length) return new Map();
    const wheres = rights.map(findableMemberWhere);
    const findable = wheres.filter((where): where is Prisma.MemberWhereInput => where !== null);
    // As in `resolve`, the SQL narrows the rows and the code compares the emails.
    const [members, teams] = (await Promise.all([
      findable.length > 0 && findable.length === wheres.length
        ? db.member.findMany({
            where: {
              AND: [
                visibleMemberWhere(),
                ...findable,
                {
                  OR: emails.map((email) => ({ email: { equals: likeLiteral(email), mode: 'insensitive' as const } })),
                },
              ],
            },
            select: { uid: true, name: true, email: true },
          })
        : [],
      db.team.findMany({
        where: {
          AND: [
            VISIBLE_TEAM_WHERE,
            {
              OR: emails.map((email) => ({
                contactMethod: { contains: likeLiteral(email), mode: 'insensitive' as const },
              })),
            },
          ],
        },
        select: { uid: true, name: true, contactMethod: true },
      }),
    ])) as [
      Array<{ uid: string; name: string; email: string | null }>,
      Array<{ uid: string; name: string; contactMethod: string | null }>
    ];
    const records = [
      ...members.map((row) => ({ kind: 'member' as const, uid: row.uid, name: row.name, email: emailKey(row.email) })),
      ...teams.map((row) => ({
        kind: 'team' as const,
        uid: row.uid,
        name: row.name,
        email: emailKey(row.contactMethod),
      })),
    ];

    const matches = new Map<string, HostLink>();
    for (const row of rows) {
      const email = emailKey(row.email);
      const hits = records.filter((record) => email && record.email === email);
      if (hits.length !== 1) continue;
      const fits = hits[0].kind === 'member' ? fitsMemberName : sharesWord;
      if (!fits(row.name, hits[0].name)) continue;
      matches.set(hostEmailRowKey(row), { kind: hits[0].kind, uid: hits[0].uid });
    }
    if (!matches.size) return matches;

    // The email decides only what the name leaves open. Settled here and not on a read, so that a name that becomes
    // someone's later does not replace the member who is linked and going.
    const { byName } = await HostMatcher.resolve(
      db,
      rows.map((row) => row.name)
    );
    for (const row of rows) {
      const named = byName.get(hostKey(row.name) ?? '');
      const found = matches.get(hostEmailRowKey(row));
      if (named && found && hostLinkKey(named) !== hostLinkKey(found)) matches.delete(hostEmailRowKey(row));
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
