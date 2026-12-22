import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import {
  emailKey,
  fitsMemberName,
  eventHostRefs,
  HostEmailRights,
  HostMatcher,
  hostKey,
  hostNamesOf,
  HostRef,
  likeLiteral,
  linkOf,
  matchOf,
  pickHostMatch,
  readHostLink,
  readStoredHostLinks,
  sharesWord,
} from './pl-event-host-match';

/** LAB-3637: which directory member or team a host or co-host name is (design D2, D3). */

const APPROVED = { memberApproval: { state: 'APPROVED' } };

const member = (uid: string, name: string, extra: Record<string, unknown> = {}) => ({
  uid,
  name,
  imageUid: null,
  deletedAt: null,
  ...APPROVED,
  ...extra,
});
const team = (uid: string, name: string, extra: Record<string, unknown> = {}) => ({
  uid,
  name,
  logoUid: null,
  status: 'ACTIVE',
  accessLevel: 'L1',
  ...extra,
});

const DIRECTORY: InMemoryTables = {
  image: [
    { uid: 'img-pl', url: 'https://img/pl.png' },
    { uid: 'img-jane', url: 'https://img/jane.jpg' },
  ],
  team: [
    team('t-pl', 'Protocol Labs', { logoUid: 'img-pl' }),
    // A deleted duplicate of the live team: hidden, so it must not make the name ambiguous.
    team('t-pl-old', 'protocol labs', { status: 'INACTIVE' }),
    team('t-l0', 'Hidden Team', { accessLevel: 'L0' }),
    team('t-null-level', 'Open Team', { accessLevel: null }),
    team('t-tie', 'Same Name'),
  ],
  member: [
    member('m-jane', 'Jane Doe', { imageUid: 'img-jane' }),
    member('m-ann', 'Ann'),
    member('m-anuj', 'Anuj Example'),
    member('m-twin-1', 'Alex Twin'),
    member('m-twin-2', 'alex twin'),
    member('m-tie', 'Same Name'),
    member('m-deleted', 'Deleted Person', { deletedAt: new Date('2026-01-01') }),
    member('m-rejected', 'Rejected Person', { memberApproval: { state: 'REJECTED' } }),
    member('m-pending', 'Pending Person', { memberApproval: { state: 'PENDING' } }),
  ],
};

async function resolve(names: Array<string | null | undefined>, tables: InMemoryTables = DIRECTORY) {
  const db = new InMemoryPrisma(tables);
  const matches = await HostMatcher.resolve(db.client(), names);
  return { matches, db, of: (name: string | null | undefined) => matchOf(matches, name) };
}

describe('hostKey', () => {
  it('trims and lower-cases, and gives null for a blank or missing name', () => {
    expect(hostKey('  Protocol LABS ')).toBe('protocol labs');
    expect(hostKey('   ')).toBeNull();
    expect(hostKey('')).toBeNull();
    expect(hostKey(null)).toBeNull();
    expect(hostKey(undefined)).toBeNull();
  });
});

describe('pickHostMatch', () => {
  const teams = [{ uid: 't1', name: 'Protocol Labs', logo: { url: 'https://img/pl.png' } }];

  it('drops a row the database returned for another key', () => {
    expect(pickHostMatch('protocol labs', [], [{ uid: 't2', name: 'Protocol_Labs', logo: null }])).toBeNull();
    expect(pickHostMatch('protocol labs', [], [...teams, { uid: 't2', name: 'Protocol_Labs', logo: null }])).toEqual({
      kind: 'team',
      uid: 't1',
      image: 'https://img/pl.png',
    });
  });

  it('gives null for zero or two hits, and the one hit otherwise', () => {
    expect(pickHostMatch('nobody', [], teams)).toBeNull();
    expect(pickHostMatch('protocol labs', [{ uid: 'm1', name: 'Protocol Labs', image: null }], teams)).toBeNull();
    expect(pickHostMatch('ann', [{ uid: 'm1', name: ' Ann ', image: null }], [])).toEqual({
      kind: 'member',
      uid: 'm1',
      image: null,
    });
  });
});

describe('HostMatcher.resolve', () => {
  it('matches after trimming and ignoring case', async () => {
    const { of } = await resolve([' protocol labs']);
    expect(of(' protocol labs')).toEqual({ kind: 'team', uid: 't-pl', image: 'https://img/pl.png' });
    expect(of('PROTOCOL LABS')).toEqual({ kind: 'team', uid: 't-pl', image: 'https://img/pl.png' });
  });

  it('matches exactly one team, also one with no access level', async () => {
    const { of } = await resolve(['Open Team']);
    expect(of('Open Team')).toEqual({ kind: 'team', uid: 't-null-level', image: null });
  });

  it('matches exactly one member, with a photo or with image null', async () => {
    const { of } = await resolve(['Jane Doe', 'ann']);
    expect(of('Jane Doe')).toEqual({ kind: 'member', uid: 'm-jane', image: 'https://img/jane.jpg' });
    expect(of('ann')).toEqual({ kind: 'member', uid: 'm-ann', image: null });
  });

  it('gives null for two members, a member and team tie, and no hit', async () => {
    const { of } = await resolve(['Alex Twin', 'Same Name', 'Nobody Here']);
    expect(of('Alex Twin')).toBeNull();
    expect(of('Same Name')).toBeNull();
    expect(of('Nobody Here')).toBeNull();
  });

  it('does not match a part of a name: "Anuj" is not "Anuj Example"', async () => {
    const { of } = await resolve(['Anuj', 'Anuj Example']);
    expect(of('Anuj')).toBeNull();
    expect(of('Anuj Example')).toEqual({ kind: 'member', uid: 'm-anuj', image: null });
  });

  it('an INACTIVE duplicate team does not block the live one', async () => {
    const { of } = await resolve(['Protocol Labs']);
    expect(of('Protocol Labs')).toEqual({ kind: 'team', uid: 't-pl', image: 'https://img/pl.png' });
  });

  it('an INACTIVE team alone never matches', async () => {
    const { of } = await resolve(['Gone Team'], { team: [team('t-gone', 'Gone Team', { status: 'INACTIVE' })] });
    expect(of('Gone Team')).toBeNull();
  });

  it('an L0 team, a deleted member, a rejected member and a pending member never match', async () => {
    const { of } = await resolve(['Hidden Team', 'Deleted Person', 'Rejected Person', 'Pending Person']);
    expect(of('Hidden Team')).toBeNull();
    expect(of('Deleted Person')).toBeNull();
    expect(of('Rejected Person')).toBeNull();
    expect(of('Pending Person')).toBeNull();
  });

  it('a hidden member with the same name as a live team does not make it ambiguous', async () => {
    const { of } = await resolve(['Lone Team'], {
      team: [team('t-lone', 'Lone Team')],
      member: [member('m-lone', 'Lone Team', { memberApproval: { state: 'REJECTED' } })],
    });
    expect(of('Lone Team')).toEqual({ kind: 'team', uid: 't-lone', image: null });
  });

  it('drops a row the database returned for another key', async () => {
    const calls: unknown[] = [];
    const db = {
      member: { findMany: async (args: unknown) => (calls.push(args), []) },
      team: {
        findMany: async (args: unknown) => (
          calls.push(args), [{ uid: 't-underscore', name: 'Protocol_Labs', logo: null }]
        ),
      },
    };
    const matches = await HostMatcher.resolve(db, ['Protocol Labs']);
    expect(matchOf(matches, 'Protocol Labs')).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('an empty or missing name gives null and no query', async () => {
    const { of, db, matches } = await resolve(['', '   ', null, undefined]);
    expect(matches.byName.size + matches.byLink.size).toBe(0);
    expect(of('')).toBeNull();
    expect(of(null)).toBeNull();
    expect(db.findManyCalls('member')).toBe(0);
    expect(db.findManyCalls('team')).toBe(0);
  });

  it('any number of names makes one members query and one teams query', async () => {
    const names = Array.from({ length: 300 }, (_, i) => `Name ${i}`).concat(['Jane Doe', 'Protocol Labs']);
    const { of, db } = await resolve(names);
    expect(of('Jane Doe')).toEqual({ kind: 'member', uid: 'm-jane', image: 'https://img/jane.jpg' });
    expect(of('Protocol Labs')).toEqual({ kind: 'team', uid: 't-pl', image: 'https://img/pl.png' });
    expect(db.findManyCalls('member')).toBe(1);
    expect(db.findManyCalls('team')).toBe(1);
  });
});

/**
 * Review of PR #3940: Prisma 4.4 sends `equals` + `mode: 'insensitive'` as `ILIKE $1`. The fixture runs it as ILIKE too
 * (a pattern ending in `\` throws, `%` and `_` are wildcards), so these fail when the key is not escaped.
 */
describe('LIKE characters in a host name', () => {
  const LIKE_DIRECTORY: InMemoryTables = {
    member: [
      member('m-acme', 'Acme Labs\\'),
      member('m-percent', '%'),
      member('m-jane', 'Jane Doe'),
      member('m-x', 'ProtocolXLabs'),
    ],
    team: [team('t-underscore', 'Protocol_Labs'), team('t-other', 'Other Team')],
  };

  /** Resolves on the fixture and counts the rows each query returned. */
  async function resolveCounting(names: string[], tables: InMemoryTables = LIKE_DIRECTORY) {
    const client = new InMemoryPrisma(tables).client() as any;
    const read = { member: 0, team: 0 };
    const counted = (model: 'member' | 'team') => ({
      findMany: async (args: any) => {
        const rows = await client[model].findMany(args);
        read[model] += rows.length;
        return rows;
      },
    });
    const matches = await HostMatcher.resolve({ member: counted('member'), team: counted('team') }, names);
    return { of: (name: string) => matchOf(matches, name), read };
  }

  it('likeLiteral escapes backslash, % and _ and leaves other text alone', () => {
    expect(likeLiteral('Acme Labs\\')).toBe('Acme Labs\\\\');
    expect(likeLiteral('%')).toBe('\\%');
    expect(likeLiteral('protocol_labs')).toBe('protocol\\_labs');
    expect(likeLiteral('a\\%_b')).toBe('a\\\\\\%\\_b');
    expect(likeLiteral('Jane Doe')).toBe('Jane Doe');
  });

  it('a name ending in a backslash matches its member and does not fail the query', async () => {
    const { of, read } = await resolveCounting(['acme labs\\']);
    expect(of('acme labs\\')).toEqual({ kind: 'member', uid: 'm-acme', image: null });
    expect(read).toEqual({ member: 1, team: 0 });
  });

  it('a name of "%" reads only rows named "%"', async () => {
    const { of, read } = await resolveCounting(['%']);
    expect(of('%')).toEqual({ kind: 'member', uid: 'm-percent', image: null });
    expect(read).toEqual({ member: 1, team: 0 });
  });

  it('"_" in a name does not match another letter', async () => {
    const both = await resolveCounting(['protocol_labs']);
    expect(both.of('protocol_labs')).toEqual({ kind: 'team', uid: 't-underscore', image: null });
    expect(both.read).toEqual({ member: 0, team: 1 });

    const onlyX = await resolveCounting(['protocol_labs'], { member: [member('m-x', 'ProtocolXLabs')], team: [] });
    expect(onlyX.of('protocol_labs')).toBeNull();
    expect(onlyX.read).toEqual({ member: 0, team: 0 });
  });

  it('sends the escaped key in the typed where, still with mode insensitive', async () => {
    const calls: any[] = [];
    const db = {
      member: { findMany: async (args: unknown) => (calls.push(args), []) },
      team: { findMany: async (args: unknown) => (calls.push(args), []) },
    };
    await HostMatcher.resolve(db, [' 100% _Acme\\ ']);
    for (const args of calls) {
      expect(args.where.AND[1]).toEqual({ OR: [{ name: { equals: '100\\% \\_acme\\\\', mode: 'insensitive' } }] });
    }
    expect(calls).toHaveLength(2);
  });
});

describe('hostNamesOf and matchOf', () => {
  it('lists the host and co-host names, not sponsors', () => {
    expect(hostNamesOf({ host: { name: 'PL' }, coHosts: [{ name: 'Jane' }, { name: 'Ann' }] })).toEqual([
      'PL',
      'Jane',
      'Ann',
    ]);
    expect(hostNamesOf({ host: null, coHosts: [] })).toEqual(['']);
  });

  it('reads null for a name that was not looked up or with no matches at all', () => {
    expect(matchOf({ byName: new Map(), byLink: new Map() }, 'PL')).toBeNull();
    expect(matchOf(undefined, 'PL')).toBeNull();
  });
});

describe('saved links (LAB-3655)', () => {
  const JANE = { kind: 'member' as const, uid: 'm-jane' };
  const TWIN_1 = { kind: 'member' as const, uid: 'm-twin-1' };
  const PL = { kind: 'team' as const, uid: 't-pl' };

  it('a row with a visible link matches it, whatever the name rule says', async () => {
    const db = new InMemoryPrisma(DIRECTORY);
    const refs: HostRef[] = [
      // Two members have this name: by name, nobody.
      { name: 'Alex Twin', link: TWIN_1 },
      // A name that matches nobody.
      { name: 'Jane at PL', link: JANE },
      { name: 'PL', link: PL },
    ];
    const matches = await HostMatcher.resolve(db.client(), refs);
    expect(refs.map((ref) => matchOf(matches, ref))).toEqual([
      { kind: 'member', uid: 'm-twin-1', image: null },
      { kind: 'member', uid: 'm-jane', image: 'https://img/jane.jpg' },
      { kind: 'team', uid: 't-pl', image: 'https://img/pl.png' },
    ]);
    expect(refs.map((ref) => linkOf(matches, ref))).toEqual([TWIN_1, JANE, PL]);
  });

  it('a row with a hidden, deleted or unknown link matches nobody, and never falls back to its name', async () => {
    const tables: InMemoryTables = {
      ...DIRECTORY,
      member: [
        ...(DIRECTORY.member ?? []),
        // Visible namesakes of each hidden link, which the name rule alone would match.
        member('m-deleted-twin', 'Deleted Person'),
        member('m-rejected-twin', 'Rejected Person'),
        member('m-pending-twin', 'Pending Person'),
        member('m-hidden-team-twin', 'Hidden Team'),
        member('m-nobody-twin', 'Nobody Known'),
      ],
      team: [...(DIRECTORY.team ?? []), team('t-old-twin', 'Old Team'), team('t-pl-old-name', 'Old PL')],
    };
    const db = new InMemoryPrisma(tables);
    const refs: HostRef[] = [
      { name: 'Deleted Person', link: { kind: 'member', uid: 'm-deleted' } },
      { name: 'Rejected Person', link: { kind: 'member', uid: 'm-rejected' } },
      { name: 'Pending Person', link: { kind: 'member', uid: 'm-pending' } },
      { name: 'Hidden Team', link: { kind: 'team', uid: 't-l0' } },
      { name: 'Old PL', link: { kind: 'team', uid: 't-pl-old' } },
      { name: 'Nobody Known', link: { kind: 'member', uid: 'm-not-there' } },
      // The right uid, the wrong kind.
      { name: 'Jane Doe', link: { kind: 'team', uid: 'm-jane' } },
    ];
    const matches = await HostMatcher.resolve(db.client(), refs);
    for (const ref of refs) {
      expect({ name: ref.name, match: matchOf(matches, ref), link: linkOf(matches, ref) }).toEqual({
        name: ref.name,
        match: null,
        link: null,
      });
    }
    // The same names with no link do match their visible namesakes.
    const byName = await HostMatcher.resolve(db.client(), ['Deleted Person', 'Hidden Team', 'Old PL', 'Jane Doe']);
    expect(matchOf(byName, 'Deleted Person')).toEqual(expect.objectContaining({ uid: 'm-deleted-twin' }));
    expect(matchOf(byName, 'Hidden Team')).toEqual(expect.objectContaining({ uid: 'm-hidden-team-twin' }));
    expect(matchOf(byName, 'Old PL')).toEqual(expect.objectContaining({ uid: 't-pl-old-name' }));
    expect(matchOf(byName, 'Jane Doe')).toEqual(expect.objectContaining({ uid: 'm-jane' }));
  });

  it('rows with no link keep the name rule next to linked rows of the same name', async () => {
    const db = new InMemoryPrisma(DIRECTORY);
    const linked: HostRef = { name: 'Same Name', link: { kind: 'member', uid: 'm-tie' } };
    const plain: HostRef = { name: 'Same Name', link: null };
    const matches = await HostMatcher.resolve(db.client(), [linked, plain, 'Ann']);
    expect(matchOf(matches, linked)).toEqual({ kind: 'member', uid: 'm-tie', image: null });
    // A member and a team share the name: by name, nobody.
    expect(matchOf(matches, plain)).toBeNull();
    expect(linkOf(matches, plain)).toBeNull();
    expect(matchOf(matches, 'Ann')).toEqual({ kind: 'member', uid: 'm-ann', image: null });
  });

  it('a page of linked and named rows makes one members query and one teams query', async () => {
    const db = new InMemoryPrisma(DIRECTORY);
    await HostMatcher.resolve(db.client(), [
      ...Array.from({ length: 30 }, (_, i): HostRef => ({ name: `Host ${i}`, link: i % 2 ? JANE : PL })),
      ...Array.from({ length: 30 }, (_, i) => `Name ${i}`),
    ]);
    expect(db.findManyCalls('member')).toBe(1);
    expect(db.findManyCalls('team')).toBe(1);
  });

  it('links of one kind and no names query only that kind', async () => {
    const members = new InMemoryPrisma(DIRECTORY);
    await HostMatcher.resolve(members.client(), [{ name: 'Jane', link: JANE }]);
    expect([members.findManyCalls('member'), members.findManyCalls('team')]).toEqual([1, 0]);

    const teams = new InMemoryPrisma(DIRECTORY);
    await HostMatcher.resolve(teams.client(), [{ name: 'PL', link: PL }]);
    expect([teams.findManyCalls('member'), teams.findManyCalls('team')]).toEqual([0, 1]);
  });

  it('a linked member is found by uid also when the page has names: their rows do not hide each other', async () => {
    const db = new InMemoryPrisma(DIRECTORY);
    const matches = await HostMatcher.resolve(db.client(), [{ name: 'X', link: TWIN_1 }, 'Protocol Labs']);
    expect(matchOf(matches, { name: 'X', link: TWIN_1 })).toEqual(expect.objectContaining({ uid: 'm-twin-1' }));
    expect(matchOf(matches, 'Protocol Labs')).toEqual(expect.objectContaining({ uid: 't-pl' }));
  });

  it('visibleLinkNames: the directory names of the visible sent links, one query per kind sent', async () => {
    const db = new InMemoryPrisma(DIRECTORY);
    const names = await HostMatcher.visibleLinkNames(db.client(), [
      JANE,
      TWIN_1,
      { kind: 'member', uid: 'm-rejected' },
      { kind: 'member', uid: 'm-deleted' },
      { kind: 'team', uid: 't-l0' },
      { kind: 'team', uid: 't-pl-old' },
      PL,
      null,
    ]);
    expect([...names.entries()].sort()).toEqual([
      ['member:m-jane', 'Jane Doe'],
      ['member:m-twin-1', 'Alex Twin'],
      ['team:t-pl', 'Protocol Labs'],
    ]);
    expect([db.findManyCalls('member'), db.findManyCalls('team')]).toEqual([1, 1]);

    const none = new InMemoryPrisma(DIRECTORY);
    expect((await HostMatcher.visibleLinkNames(none.client(), [null, undefined])).size).toBe(0);
    expect([none.findManyCalls('member'), none.findManyCalls('team')]).toEqual([0, 0]);
  });
});

describe('eventHostRefs and readStoredHostLinks (LAB-3655)', () => {
  const JANE = { kind: 'member' as const, uid: 'm-jane' };
  const TWIN_1 = { kind: 'member' as const, uid: 'm-twin-1' };
  const TWIN_2 = { kind: 'member' as const, uid: 'm-twin-2' };
  const details = (host: string | null, coHosts: string[]) => ({
    host: host === null ? null : { name: host },
    coHosts: coHosts.map((name) => ({ name })),
  });

  it('the host link applies while the host name is the one it was saved for, trimmed and ignoring case', () => {
    const stored = { hostLink: { ...JANE, name: 'Jane Doe' } };
    expect(eventHostRefs(details(' jane DOE', []), stored).host).toEqual({
      name: ' jane DOE',
      link: JANE,
      emailMatch: null,
    });
    // A sync or an old write path changed the name: the link no longer applies, the name rule does.
    expect(eventHostRefs(details('Jane Roe', []), stored).host).toEqual({
      name: 'Jane Roe',
      link: null,
      emailMatch: null,
    });
    expect(eventHostRefs(details(null, []), stored).host).toBeNull();
  });

  it('LAB-3755: so does the stored email match, which is read apart from the link', () => {
    const stored = {
      hostLink: null,
      hostEmailMatch: { ...JANE, name: 'Janie Doe' },
      coHosts: [{ name: 'Al', email: 'al@pl.xyz', link: null, emailMatch: TWIN_1 }],
    };
    expect(eventHostRefs(details('janie doe', ['Al', 'Ann']), stored)).toEqual({
      host: { name: 'janie doe', link: null, emailMatch: JANE },
      coHosts: [
        { name: 'Al', link: null, emailMatch: TWIN_1 },
        { name: 'Ann', link: null, emailMatch: null },
      ],
    });
    expect(eventHostRefs(details('Jane Roe', []), stored).host).toMatchObject({ emailMatch: null });
  });

  it('a co-host takes the link of the stored row at its place, else of the first stored row with its name', () => {
    const stored = {
      coHosts: [
        { name: 'Alex Twin', email: null, link: TWIN_2 },
        { name: 'Alex Twin', email: null, link: TWIN_1 },
        { name: 'Jane Doe', email: 'j@pl.xyz', link: JANE },
      ],
    };
    expect(eventHostRefs(details(null, ['Alex Twin', 'alex twin', 'Ann']), stored).coHosts).toEqual([
      { name: 'Alex Twin', link: TWIN_2, emailMatch: null },
      { name: 'alex twin', link: TWIN_1, emailMatch: null },
      { name: 'Ann', link: null, emailMatch: null },
    ]);
    // Moved: Jane is first now, and found by her name.
    expect(eventHostRefs(details(null, ['Jane Doe']), stored).coHosts).toEqual([
      { name: 'Jane Doe', link: JANE, emailMatch: null },
    ]);
    expect(eventHostRefs(details(null, ['  ']), stored).coHosts).toEqual([
      { name: '  ', link: null, emailMatch: null },
    ]);
  });

  it('reads nothing from an event with no private details, and ignores links that are not { kind, uid }', () => {
    expect(eventHostRefs(details('Jane Doe', ['Ann']), null)).toEqual({
      host: { name: 'Jane Doe', link: null, emailMatch: null },
      coHosts: [{ name: 'Ann', link: null, emailMatch: null }],
    });
    expect(
      readStoredHostLinks({
        hostLink: { kind: 'person', uid: 'm-jane', name: 'Jane Doe' },
        coHosts: [{ name: 'A', link: { kind: 'member' } }, { name: 'B', link: { kind: 'team', uid: '' } }, 'C'],
      })
    ).toEqual({
      host: null,
      hostEmailMatch: null,
      coHosts: [
        { name: 'A', link: null, emailMatch: null },
        { name: 'B', link: null, emailMatch: null },
      ],
    });
    // A host link stored with no name is never used.
    expect(readStoredHostLinks({ hostLink: { ...JANE, name: ' ' } }).host).toBeNull();
    expect(readHostLink({ ...JANE, extra: 1 })).toEqual(JANE);
  });
});

describe('host emails (LAB-3755)', () => {
  it('emailKey: trimmed, lower case, without mailto:', () => {
    expect(emailKey(' MailTo: Events@PL.xyz ')).toBe('events@pl.xyz');
    expect(emailKey('events@pl.xyz')).toBe('events@pl.xyz');
    for (const blank of [null, undefined, ' ', 'mailto:']) expect(emailKey(blank)).toBeNull();
  });

  it('matchEmails reads LIKE characters in an email as plain ones', async () => {
    const db = new InMemoryPrisma({
      member: [member('m-1', 'Ann Lee', { email: 'ann\\lee@x.org' })],
      team: [team('t-1', 'Ann Labs', { contactMethod: 'labs\\ann@x.org' })],
    }).client();
    const rows = [
      { name: 'Ann', email: 'ann\\lee@x.org' },
      { name: 'Ann', email: 'labs\\ann@x.org' },
    ];
    const matches = await HostMatcher.matchEmails(db as any, rows, [{ members: 'all' }]);
    expect([...matches.values()]).toEqual([
      { kind: 'member', uid: 'm-1' },
      { kind: 'team', uid: 't-1' },
    ]);
  });

  it.each([
    // The last words are equal.
    ['Bob Smith', 'Robert Smith'],
    ['Jane Doe', 'Jane Mary Doe'],
    ['Jane Mary Doe', 'Jane Doe'],
    // Every word of the shorter name fits a word of the longer one, in any order; one letter fits a word it starts.
    ['Jane', 'Jane Doe'],
    ['Jane D.', 'Jane Doe'],
    ['Jane D', 'Jane Doe'],
    ['Jane D.', 'Jane D'],
    ['D. Jane', 'Jane D.'],
    ['J. Doe', 'Doe Jane'],
    ['Doe', 'Jane Doe'],
    ['Wei Zhang', 'Zhang Wei'],
    ['Maria Garcia', 'Maria Garcia-Lopez'],
    ['JOSE Garcia', 'José García-López'],
    ['李明', '李明 (Ming)'],
    ["Pat O'Neil", 'pat o’neil jones'],
    // A longer typed name may add titles and suffixes only.
    ['Dr. Jane Doe', 'Jane Doe'],
    ['Prof Dr Jane', 'Jane'],
    ...['Dr', 'Prof', 'Mr', 'Mrs', 'Ms', 'Jr', 'Sr', 'II', 'III', 'PhD', 'Ph.D.'].map((word) => [
      `Jane Doe ${word}`,
      'Jane Doe',
    ]),
  ])('typed "%s" fits the member "%s"', (typed, name) => {
    expect(fitsMemberName(typed, name)).toBe(true);
  });

  it.each([
    ['Morgan Labs', 'Morgan Lee'],
    ['Lee Foundation', 'Morgan Lee'],
    ['Morgan Lee Foundation', 'Morgan Lee'],
    ['Jane Doe Studio', 'Jane Doe'],
    ['Jane Doe Dr Studio', 'Jane Doe'],
    ['Jane Smith', 'Jane Doe'],
    ['Jane Dr', 'Jane Doe'],
    ['Zac', 'Zachary Stone'],
    ['Zachary', 'Zac Stone'],
    ['Art Basel', 'Arthur Dent'],
    ['The Graph', 'Theo Smith'],
    // An initial or a suffix in common is not a last name in common.
    ['Jane D', 'Bob D'],
    ['Jane Doe Jr', 'Morgan Lee Jr'],
    // A letter of the profile name fits only the same letter typed, not a word.
    ['Morgan Labs', 'Morgan L.'],
    ['Labs Morgan Dr', 'Morgan L.'],
    ['Jane Doe', 'Jane D.'],
    // Initials alone, or with a title, are not a name.
    ['J.', 'Jane Doe'],
    ['J. D.', 'Jane Doe'],
    ['Dr J.', 'Jane Dr Doe'],
    ['Dr J.', 'J.'],
    ['Dr J.', 'Jane'],
    // One word fits one word.
    ['Jane Jane', 'Jane Doe'],
    ['Doe D.', 'Doe Mary'],
    ['', 'Jane Doe'],
    ['Jane Doe', ''],
    ['!!!', '???'],
  ])('typed "%s" does not fit the member "%s"', (typed, name) => {
    expect(fitsMemberName(typed, name)).toBe(false);
  });

  it('matchEmails finds a member only when every one of the rights allows it, in any order', async () => {
    const db = new InMemoryPrisma({ member: [member('m-1', 'Ann Lee', { email: 'ann@x.org' })], team: [] }).client();
    const found = async (...rights: HostEmailRights[]) =>
      (await HostMatcher.matchEmails(db as any, [{ name: 'Ann', email: 'ann@x.org' }], rights)).size;
    const own: HostEmailRights = { members: 'own', ownUid: 'm-1' };
    const other: HostEmailRights = { members: 'own', ownUid: 'm-2' };
    expect(await found({ members: 'all' }, own)).toBe(1);
    expect(await found({ members: 'all' }, other)).toBe(0);
    expect(await found(other, { members: 'all' })).toBe(0);
    expect(await found({ members: 'none' }, { members: 'all' })).toBe(0);
  });

  it.each([
    ['Jane D.', 'Jane Doe'],
    ['Zac', 'Zachary Stone'],
    ['Zac S.', 'Zachary Stone'],
    ['Proto', 'Protofire Guild'],
    ['Janie Doe', 'Jane Doe'],
    ['Graph Events', 'The Graph'],
    ['JOSE Garcia', 'José García-López'],
    ['Protocol Labs Events', 'Protocol Labs'],
    ['Li', 'Li Wei'],
    ['李明', '李明 (Ming)'],
    ['Олег', 'Олег В.'],
    // A directory name of filler words only counts when the typed name holds all of it.
    ['Protocol Labs', 'Protocol Labs'],
  ])('typed "%s" shares a word with "%s"', (typed, name) => {
    expect(sharesWord(typed, name)).toBe(true);
  });

  it.each([
    ['Vova', 'Volodymyr Koval'],
    ['Protocol Labs', 'Jane Doe'],
    // Two letters do not start a longer word, and an initial is not a word.
    ['Za', 'Zachary Stone'],
    ['Jane D', 'Bob D'],
    // The end or the middle of a word does not count.
    ['Anna', 'Joanna Lee'],
    ['', 'Jane Doe'],
    ['Jane Doe', ''],
    ['!!!', '???'],
    // Filler words are not shared words, and do not start one.
    ['The Graph', 'Theo Smith'],
    ['The Team', 'Theo Smith'],
    ['The', 'Theo Smith'],
    ['Ethereum Foundation', 'Filecoin Foundation'],
    ['Acme Labs', 'Protocol Labs'],
    ['Protocol Events', 'Protocol Labs'],
    ...[
      'the',
      'and',
      'of',
      'an',
      'for',
      'foundation',
      'labs',
      'lab',
      'network',
      'dao',
      'protocol',
      'inc',
      'ltd',
      'team',
    ].map((word) => [`Acme ${word}`, `Zenith ${word}`]),
    // The start of a word counts for the first word of the directory name, when it is all that was typed.
    ['Art Basel', 'Arthur Dent'],
    ['Art Foundation', 'Arthur Dent'],
    ['Sto', 'Zachary Stone'],
    ['Zachary', 'Zac Stone'],
  ])('typed "%s" shares no word with "%s"', (typed, name) => {
    expect(sharesWord(typed, name)).toBe(false);
  });
});
