import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import { HostMatcher, hostKey, hostNamesOf, likeLiteral, matchOf, pickHostMatch } from './pl-event-host-match';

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
    expect(matches.size).toBe(0);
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
    expect(matchOf(new Map(), 'PL')).toBeNull();
    expect(matchOf(undefined, 'PL')).toBeNull();
  });
});
