jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));

import { InMemoryPrisma, InMemoryTables } from './fixtures/in-memory-prisma';
import { EVENTS_PLACEHOLDER_TEAM_UID } from './pl-event-contributors';
import { HostMatcher, HostRef, matchOf } from './pl-event-host-match';
import { suggestHosts } from './pl-event-host-suggestions.service';

/** LAB-3655: members and teams the submit form suggests for the host and co-host fields. */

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
const range = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, '0'));

async function suggest(tables: InMemoryTables, query: string) {
  const db = new InMemoryPrisma(tables);
  const { items } = await suggestHosts(db.client(), query);
  return { items, db, names: items.map((item) => item.name) };
}

describe('host suggestions: order', () => {
  // The uids run against the names, and the table order is neither, so no order can come from them.
  const TABLES: InMemoryTables = {
    member: [
      member('m-1', 'Zoe Annan'),
      member('m-2', 'Joanna Lee'),
      member('m-3', 'Annabel Zed'),
      member('m-4', 'ann lowercase'),
      member('m-5', 'Somebody Else'),
    ],
    team: [team('t-1', 'Mann Co'), team('t-2', 'Big Annual Co'), team('t-3', 'Annex Labs'), team('t-4', 'Other')],
  };

  it('starts with the query first, then a word that starts with it, then any other contains; A to Z ignoring case', async () => {
    const { items } = await suggest(TABLES, 'ann');
    expect(items.map((item) => [item.kind, item.name])).toEqual([
      // Starts with "ann", members and teams mixed. Ignoring case, "ann lowercase" comes before "Annabel".
      ['member', 'ann lowercase'],
      ['member', 'Annabel Zed'],
      ['team', 'Annex Labs'],
      // A word inside the name starts with "ann".
      ['team', 'Big Annual Co'],
      ['member', 'Zoe Annan'],
      // Contains "ann" anywhere else.
      ['member', 'Joanna Lee'],
      ['team', 'Mann Co'],
    ]);
  });

  it('ignores the case of the query', async () => {
    expect((await suggest(TABLES, 'ANN')).names).toEqual((await suggest(TABLES, 'ann')).names);
  });

  it('gives no suggestions when nothing contains the query', async () => {
    expect((await suggest(TABLES, 'qqq')).items).toEqual([]);
  });

  it('suggests each member or team once, though several of its queries return it', async () => {
    // "Ann Ann" starts with "ann", has a word that starts with it, and contains it.
    const { items } = await suggest({ member: [member('m-1', 'Ann Ann')], team: [] }, 'ann');
    expect(items.map((item) => item.uid)).toEqual(['m-1']);
  });

  // More rows than one query reads (12), stored Z to A, so the first 8 come only from reading them A to Z.
  it('returns at most 8 members, the first 8 in order', async () => {
    const tables = {
      member: range(15)
        .reverse()
        .map((n) => member(`m-${n}`, `Anna ${n}`)),
      team: [team('t-1', 'Banana Co')],
    };
    expect((await suggest(tables, 'anna')).names).toEqual(range(8).map((n) => `Anna ${n}`));
  });

  it('returns at most 8 teams, the first 8 in order', async () => {
    const tables = {
      member: [member('m-1', 'Banana Lee')],
      team: range(15)
        .reverse()
        .map((n) => team(`t-${n}`, `Anna Team ${n}`)),
    };
    expect((await suggest(tables, 'anna')).names).toEqual(range(8).map((n) => `Anna Team ${n}`));
  });

  it('names that start with the query are not crowded out by earlier names with a word that starts with it', async () => {
    // Twelve "Aaron Jo.." sort before "John Smith"; a single "contains" query of 12 rows would miss John.
    const tables = {
      member: [...range(12).map((n) => member(`m-${n}`, `Aaron Jo${n}`)), member('m-john', 'John Smith')],
      team: [],
    };
    const { names } = await suggest(tables, 'jo');
    expect(names[0]).toBe('John Smith');
    expect(names.slice(1)).toEqual(range(7).map((n) => `Aaron Jo${n}`));
  });

  it('names with a word that starts with the query are not crowded out by earlier names that only contain it', async () => {
    const tables = {
      member: [...range(12).map((n) => member(`m-${n}`, `Ajo ${n}`)), member('m-zed', 'Zed Jones')],
      team: [],
    };
    const { names } = await suggest(tables, 'jo');
    expect(names[0]).toBe('Zed Jones');
    expect(names.slice(1)).toEqual(range(7).map((n) => `Ajo ${n}`));
  });
});

describe('host suggestions: who can be suggested', () => {
  it('only members and teams a host name can match: visible members, live public teams', async () => {
    const tables: InMemoryTables = {
      member: [
        member('m-ok', 'Ann Visible'),
        member('m-deleted', 'Ann Deleted', { deletedAt: new Date('2026-01-01') }),
        member('m-rejected', 'Ann Rejected', { memberApproval: { state: 'REJECTED' } }),
        member('m-pending', 'Ann Pending', { memberApproval: { state: 'PENDING' } }),
      ],
      team: [
        team('t-ok', 'Ann Team'),
        team('t-null-level', 'Ann Open Team', { accessLevel: null }),
        team('t-inactive', 'Ann Inactive', { status: 'INACTIVE' }),
        team('t-l0', 'Ann Stealth', { accessLevel: 'L0' }),
      ],
    };
    const { items } = await suggest(tables, 'ann');
    expect(items.map((item) => item.uid)).toEqual(['t-null-level', 't-ok', 'm-ok']);
  });

  it('hidden members and teams do not take the rows the visible ones need', async () => {
    // Twelve hidden "Ann A.." sort before the visible "Ann Zed" (and twelve deleted teams before "Ann Zulu Team").
    const tables: InMemoryTables = {
      member: [
        ...range(12).map((n) => member(`m-${n}`, `Ann A${n}`, { memberApproval: { state: 'REJECTED' } })),
        member('m-zed', 'Ann Zed'),
      ],
      team: [
        ...range(12).map((n) => team(`t-${n}`, `Ann A${n} Team`, { status: 'INACTIVE' })),
        team('t-zulu', 'Ann Zulu Team'),
      ],
    };
    expect((await suggest(tables, 'ann')).names).toEqual(['Ann Zed', 'Ann Zulu Team']);
  });
});

describe("host suggestions: the events app's placeholder team", () => {
  const TABLES: InMemoryTables = {
    member: [member('m-1', 'Zac -- Cohen')],
    team: [team(EVENTS_PLACEHOLDER_TEAM_UID, '--'), team('t-1', 'Dash -- Co')],
    teamMemberRole: [{ id: 1, memberUid: 'm-1', teamUid: EVENTS_PLACEHOLDER_TEAM_UID, mainTeam: true }],
  };

  it('a member whose main team it is gets no team', async () => {
    const { items } = await suggest(TABLES, 'zac');
    expect(items.map((item) => [item.uid, item.team])).toEqual([['m-1', null]]);
  });

  it('is never suggested itself; other teams with its text are', async () => {
    const { items } = await suggest(TABLES, '--');
    expect(items.map((item) => item.uid)).toEqual(['t-1', 'm-1']);
  });
});

describe('host suggestions: the query is text, not a pattern', () => {
  const TABLES: InMemoryTables = {
    member: [member('m-under', 'Jane_Doe'), member('m-space', 'Jane Doe'), member('m-slash', 'Fab\\Lab')],
    team: [team('t-pct', '100% Labs'), team('t-zero', '1000 Labs'), team('t-plain', 'Fabulous')],
  };

  it('_ matches only _', async () => {
    expect((await suggest(TABLES, 'e_d')).names).toEqual(['Jane_Doe']);
  });

  it('% matches only %', async () => {
    expect((await suggest(TABLES, '100%')).names).toEqual(['100% Labs']);
  });

  it('a query ending in \\ matches only the backslash and does not fail', async () => {
    expect((await suggest(TABLES, 'ab\\')).names).toEqual(['Fab\\Lab']);
  });
});

describe('host suggestions: namesakes are all suggested, and a pick links to itself by uid', () => {
  const TABLES: InMemoryTables = {
    member: [
      member('m-ak-2', 'alex kim'),
      member('m-ak-1', 'Alex Kim'),
      member('m-akb', 'Alex Kimball'),
      member('m-fc', 'Filecoin'),
      member('m-spacey', ' Jane Spacey '),
      member('m-spacey-2', 'Jane Spaceyson'),
      // A hidden namesake is never suggested.
      member('m-akb-hidden', 'Alex Kimball', { memberApproval: { state: 'REJECTED' } }),
    ],
    team: [
      team('t-fc', 'Filecoin'),
      team('t-fcf', 'Filecoin Foundation'),
      team('t-pl', 'Protocol Labs'),
      team('t-pl-old', 'protocol labs', { status: 'INACTIVE' }),
      team('t-a', 'Team A'),
      team('t-b', 'Team B'),
    ],
    teamMemberRole: [
      { id: 1, memberUid: 'm-ak-1', teamUid: 't-a', mainTeam: true },
      { id: 2, memberUid: 'm-ak-2', teamUid: 't-b', mainTeam: true },
    ],
  };

  it('two members with one name (any case) are both suggested, told apart by their team; ties go by uid', async () => {
    const { items } = await suggest(TABLES, 'alex');
    expect(items.map((item) => [item.uid, item.name, item.team])).toEqual([
      ['m-ak-1', 'Alex Kim', 'Team A'],
      ['m-ak-2', 'alex kim', 'Team B'],
      ['m-akb', 'Alex Kimball', null],
    ]);
  });

  it('a member and a team with one name are both suggested, the member first', async () => {
    expect((await suggest(TABLES, 'filecoin')).items.map((item) => item.uid)).toEqual(['m-fc', 't-fc', 't-fcf']);
  });

  it('a hidden team with the same name as a live one is not suggested', async () => {
    expect((await suggest(TABLES, 'protocol')).items.map((item) => item.uid)).toEqual(['t-pl']);
  });

  it('a name stored with stray spaces is suggested, as stored', async () => {
    expect((await suggest(TABLES, 'spacey')).items.map((item) => [item.uid, item.name])).toEqual([
      ['m-spacey', ' Jane Spacey '],
      ['m-spacey-2', 'Jane Spaceyson'],
    ]);
  });

  it('every suggestion, saved with its link, resolves through HostMatcher to the same member or team', async () => {
    const db = new InMemoryPrisma(TABLES);
    for (const query of ['alex', 'filecoin', 'protocol', 'spacey', 'an', 'la', 'co']) {
      const { items } = await suggestHosts(db.client(), query);
      const refs: HostRef[] = items.map((item) => ({ name: item.name, link: { kind: item.kind, uid: item.uid } }));
      const matches = await HostMatcher.resolve(db.client(), refs);
      refs.forEach((ref, index) => {
        expect({ query, name: ref.name, match: matchOf(matches, ref) }).toEqual({
          query,
          name: ref.name,
          match: { kind: items[index].kind, uid: items[index].uid, image: items[index].image },
        });
      });
    }
  });
});

describe('host suggestions: fields', () => {
  const TABLES: InMemoryTables = {
    image: [
      { uid: 'img-ann', url: 'https://img/ann.jpg' },
      { uid: 'img-team', url: 'https://img/team.png' },
    ],
    member: [
      member('m-main', 'Ann Main', { imageUid: 'img-ann' }),
      member('m-hidden-main', 'Ann Hidden Main'),
      member('m-no-main', 'Ann No Main'),
      member('m-none', 'Ann None'),
    ],
    team: [
      team('t-pl', 'Protocol Labs', { logoUid: 'img-team' }),
      team('t-other', 'Other Team'),
      team('t-l0', 'Stealth Co', { accessLevel: 'L0' }),
      team('t-dead', 'Dead Co', { status: 'INACTIVE' }),
    ],
    // The non-main rows come first, so a rule that takes the first role picks the wrong team.
    teamMemberRole: [
      { id: 1, memberUid: 'm-main', teamUid: 't-other', mainTeam: false },
      { id: 2, memberUid: 'm-main', teamUid: 't-pl', mainTeam: true },
      { id: 3, memberUid: 'm-hidden-main', teamUid: 't-other', mainTeam: false },
      { id: 4, memberUid: 'm-hidden-main', teamUid: 't-l0', mainTeam: true },
      { id: 5, memberUid: 'm-no-main', teamUid: 't-other', mainTeam: false },
      { id: 6, memberUid: 'm-none', teamUid: 't-dead', mainTeam: true },
    ],
  };

  it('a member: photo URL and main team name', async () => {
    const { items } = await suggest(TABLES, 'ann main');
    expect(items).toEqual([
      { kind: 'member', uid: 'm-main', name: 'Ann Main', image: 'https://img/ann.jpg', team: 'Protocol Labs' },
    ]);
  });

  it('team is null when the main team is hidden, when no team is main, or with no team; image null with no photo', async () => {
    const { items } = await suggest(TABLES, 'ann');
    expect(items).toEqual([
      { kind: 'member', uid: 'm-hidden-main', name: 'Ann Hidden Main', image: null, team: null },
      { kind: 'member', uid: 'm-main', name: 'Ann Main', image: 'https://img/ann.jpg', team: 'Protocol Labs' },
      { kind: 'member', uid: 'm-no-main', name: 'Ann No Main', image: null, team: null },
      { kind: 'member', uid: 'm-none', name: 'Ann None', image: null, team: null },
    ]);
  });

  it('a team: logo URL, and team always null', async () => {
    const { items } = await suggest(TABLES, 'protocol');
    expect(items).toEqual([
      { kind: 'team', uid: 't-pl', name: 'Protocol Labs', image: 'https://img/team.png', team: null },
    ]);
  });

  it('the photo and the logo come with the name queries; no other member or team read', async () => {
    const db = new InMemoryPrisma(TABLES);
    const client = db.client();
    const selects: unknown[] = [];
    for (const delegate of [client.member, client.team]) {
      const findMany = delegate.findMany;
      delegate.findMany = (args) => {
        selects.push(args?.select);
        return findMany(args);
      };
    }
    const { items } = await suggestHosts(client, 'ann main');
    expect(items[0].image).toBe('https://img/ann.jpg');
    expect(selects).toEqual([
      { uid: true, name: true, image: { select: { url: true } } },
      { uid: true, name: true, logo: { select: { url: true } } },
    ]);
  });

  it('a main role that has ended gives no team; one that ends later still counts', async () => {
    const tables: InMemoryTables = {
      member: [member('m-ended', 'Ann Ended'), member('m-leaving', 'Ann Leaving')],
      team: [team('t-pl', 'Protocol Labs')],
      teamMemberRole: [
        { id: 1, memberUid: 'm-ended', teamUid: 't-pl', mainTeam: true, endDate: new Date('2020-01-01') },
        { id: 2, memberUid: 'm-leaving', teamUid: 't-pl', mainTeam: true, endDate: new Date('2999-01-01') },
      ],
    };
    const { items } = await suggest(tables, 'ann');
    expect(items.map((item) => [item.uid, item.team])).toEqual([
      ['m-ended', null],
      ['m-leaving', 'Protocol Labs'],
    ]);
  });
});

describe('host suggestions: how many reads', () => {
  const tables = (count: number): InMemoryTables => ({
    member: range(count).map((n) => member(`m-${n}`, `Anna ${n}`)),
    team: [team('t-1', 'Anna Team')],
  });

  it('a kind with fewer than 12 names containing the query is read by one query', async () => {
    const { db } = await suggest(tables(11), 'anna');
    expect(db.findManyCalls('member')).toBe(1);
    expect(db.findManyCalls('team')).toBe(1);
  });

  it('a kind with 12 such names also reads "starts with" and "word starts with"; the other kind does not', async () => {
    const { db } = await suggest(tables(12), 'anna');
    expect(db.findManyCalls('member')).toBe(3);
    expect(db.findManyCalls('team')).toBe(1);
  });

  it('main teams are read once, and only for the members returned', async () => {
    const db = new InMemoryPrisma(tables(15));
    const client = db.client();
    const findMany = client.teamMemberRole.findMany;
    const wheres: any[] = [];
    client.teamMemberRole.findMany = (args) => {
      wheres.push(args?.where);
      return findMany(args);
    };
    await suggestHosts(client, 'anna');
    expect(wheres.map((where) => where.memberUid)).toEqual([{ in: range(8).map((n) => `m-${n}`) }]);
  });

  it('no main team read when no member is returned', async () => {
    const { db } = await suggest(tables(0), 'anna');
    expect(db.findManyCalls('teamMemberRole')).toBe(0);
  });
});
