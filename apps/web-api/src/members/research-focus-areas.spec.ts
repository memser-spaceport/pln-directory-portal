// MemberController's import chain reaches the `ai` / `@ai-sdk/*` packages (untranspiled ESM
// this jest config can't parse); stub them like members-search-stats.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());

import { MemberFilterQueryParams } from '@protocol-labs-network/contracts';
import { TeamStatus } from '@prisma/client';

import { MembersService } from './members.service';
import { MemberSearchFilters } from './member-search-filters';
import { memberSearchWhere } from './member-search-where';
import { MEMBER_SEARCH_MAX_RESULTS } from './member-search.constants';
import { researchFocusAreasWhere } from './research-focus-areas-where';

// LAB-3630: the Researchers "Team focus area" filter (`researchFocusAreas`) and its options endpoint.

const NOW = new Date('2026-12-14T12:00:00.000Z');
const PAST = new Date('2026-01-01T00:00:00.000Z');
const FUTURE = new Date('2027-06-01T00:00:00.000Z');

interface TeamFixture {
  uid: string;
  name: string;
  accessLevel: string | null;
  status: TeamStatus;
  industryTags: { title: string }[];
  teamFocusAreas: { ancestorArea: { title: string } }[];
}

interface MemberFixture {
  id: number;
  name: string;
  isServiceAccount: boolean;
  memberApproval: { state: string };
  teamMemberRoles: { role: string; endDate: Date | null; team: TeamFixture }[];
}

const team = (uid: string, overrides: Partial<TeamFixture> & { areas?: string[] } = {}): TeamFixture => ({
  uid,
  name: uid,
  accessLevel: 'L4',
  status: TeamStatus.ACTIVE,
  industryTags: [{ title: 'DeSci' }],
  teamFocusAreas: (overrides.areas ?? ['Public Goods']).map((title) => ({ ancestorArea: { title } })),
  ...overrides,
});

const member = (id: number, roles: MemberFixture['teamMemberRoles'], name = `Member ${id}`): MemberFixture => ({
  id,
  name,
  isServiceAccount: false,
  memberApproval: { state: 'APPROVED' },
  teamMemberRoles: roles,
});

const role = (onTeam: TeamFixture, endDate: Date | null = null, title = 'Researcher') => ({
  role: title,
  endDate,
  team: onTeam,
});

describe('researchFocusAreasWhere', () => {
  it.each([undefined, [], [''], ['  '], ''])('adds no filter for %p', (value) => {
    expect(researchFocusAreasWhere(value as string[] | undefined, NOW)).toBeUndefined();
  });

  it('drops a value that is not a string, as `key[x]=y` sends', () => {
    expect(researchFocusAreasWhere({ x: 'y' } as unknown as string[], NOW)).toBeUndefined();
  });

  it('accepts a single value as a one-element list, and matches titles without case', () => {
    const where = researchFocusAreasWhere('public goods' as unknown as string[], NOW);
    expect(matches(member(1, [role(team('desci'))]), where)).toBe(true);
  });

  it.each([
    ['a current role on a listed team in the area', role(team('desci')), true],
    ['a role ending in the future', role(team('desci'), FUTURE), true],
    ['an ended role', role(team('desci'), PAST), false],
    ['a BCI team', role(team('bci', { industryTags: [{ title: 'bci' }] })), true],
    ['a listed team without DeSci or BCI tags', role(team('ft', { industryTags: [{ title: 'Frontier Tech' }] })), true],
    ['a team with a null access level', role(team('null-level', { accessLevel: null })), true],
    ['an L0 team', role(team('hidden', { accessLevel: 'L0' })), false],
    ['a deleted team', role(team('deleted', { status: TeamStatus.INACTIVE })), false],
    ['a team in another area', role(team('other', { areas: ['Digital Human Rights'] })), false],
  ])('%s: %p', (_label, teamRole, expected) => {
    const where = researchFocusAreasWhere(['Public Goods'], NOW);
    expect(matches(member(1, [teamRole]), where)).toBe(expected);
  });

  it('needs all rules on the same role, not spread over two roles', () => {
    const ended = role(team('desci'), PAST);
    const hidden = role(team('hidden', { accessLevel: 'L0' }));
    expect(matches(member(1, [ended, hidden]), researchFocusAreasWhere(['Public Goods'], NOW))).toBe(false);
  });

  it('matches any of several titles, and an unknown title matches nothing', () => {
    const subject = member(1, [role(team('desci', { areas: ['Digital Human Rights'] }))]);
    expect(matches(subject, researchFocusAreasWhere(['Public Goods', 'Digital Human Rights'], NOW))).toBe(true);
    expect(matches(subject, researchFocusAreasWhere(['No Such Area'], NOW))).toBe(false);
  });

  it('is part of the members-search where, AND-ed with the collection', async () => {
    const desciEngineer = member(1, [role(team('desci'), null, 'Engineer')]);
    const ftResearcher = member(2, [role(team('ft', { industryTags: [] }), null, 'Researcher')]);
    const plStaffOnDesci = member(3, [
      role(team('desci'), null, 'Researcher'),
      role(team('pl', { name: 'Protocol Labs', industryTags: [] }), null, 'Researcher'),
    ]);
    const pending = { ...member(4, [role(team('desci'))]), memberApproval: { state: 'PENDING' } };
    const members = [desciEngineer, ftResearcher, plStaffOnDesci, pending];

    const listed = async (filters: MemberSearchFilters) => {
      const where = await memberSearchWhere(rawQueryPrisma(), filters);
      return members.filter((subject) => matches(subject, where)).map((subject) => subject.id);
    };

    expect(await listed({ collection: 'researchers' })).toEqual([2]);
    expect(await listed({ collection: 'researchers', researchFocusAreas: ['Public Goods'] })).toEqual([2]);
    expect(await listed({ researchFocusAreas: ['Public Goods'] })).toEqual([1, 2, 3]);
    expect(await listed({ collection: 'researchers', researchFocusAreas: ['Nope'] })).toEqual([]);
  });

  it('is a documented members-search query param', () => {
    expect(MemberFilterQueryParams.parse({ researchFocusAreas: ['Public Goods'] })).toEqual({
      researchFocusAreas: ['Public Goods'],
    });
  });
});

describe('MembersService.searchMembersResearchFocusAreas', () => {
  const AREAS = ['Public Goods', 'Digital Human Rights', 'Empty Area', 'Advanced Technologies'];

  const MEMBERS = [
    member(1, [role(team('pg-1'))], 'Ada'),
    member(2, [role(team('pg-2', { industryTags: [] }), null, 'Research Scientist')], 'Grace'),
    member(3, [role(team('dhr', { areas: ['Digital Human Rights'] }))], 'Alan'),
    member(4, [role(team('both', { areas: ['Digital Human Rights', 'Advanced Technologies'] }))], 'Barbara'),
    member(5, [role(team('at', { areas: ['Advanced Technologies'] }), null, 'Professor')], 'Edsger'),
    member(6, [role(team('pg-ended'), PAST)], 'Ken'),
    member(7, [role(team('pg-hidden', { accessLevel: 'L0' }))], 'Dennis'),
    member(8, [role(team('pl', { name: 'Protocol Labs', areas: ['Public Goods'] }))], 'Juan'),
    member(9, [role(team('pg-3'))], 'Linus'),
    member(10, [role(team('pg-desci-eng'), null, 'Engineer')], 'Brian'),
  ];

  const build = () => {
    const prisma = {
      focusArea: {
        findMany: jest.fn(async ({ where }: { where: { parentUid: null } }) =>
          where.parentUid === null ? AREAS.map((title) => ({ title })) : []
        ),
      },
      member: {
        count: jest.fn(
          async ({ where }: { where: unknown }) => MEMBERS.filter((subject) => matches(subject, where)).length
        ),
      },
      $queryRaw: jest.fn(async () => []),
    };
    const service = Object.create(MembersService.prototype) as MembersService;
    Object.assign(service, { prisma });
    return { service, prisma };
  };

  it('counts researchers per top-level area, drops zero counts, and orders by count then title', async () => {
    const { service, prisma } = build();
    expect(await service.searchMembersResearchFocusAreas({})).toEqual({
      items: [
        { title: 'Public Goods', count: 3 },
        { title: 'Advanced Technologies', count: 2 },
        { title: 'Digital Human Rights', count: 2 },
      ],
    });
    expect(prisma.focusArea.findMany).toHaveBeenCalledWith({ where: { parentUid: null }, select: { title: true } });
  });

  it('applies the other members-search filters', async () => {
    const { service } = build();
    expect(await service.searchMembersResearchFocusAreas({ search: 'ra' })).toEqual({
      items: [
        { title: 'Advanced Technologies', count: 1 },
        { title: 'Digital Human Rights', count: 1 },
        { title: 'Public Goods', count: 1 },
      ],
    });
    expect(await service.searchMembersResearchFocusAreas({ search: 'nobody' })).toEqual({ items: [] });
  });

  it('caps each count at the list total cap when a search term is set, like the list', async () => {
    const { service, prisma } = build();
    prisma.member.count.mockResolvedValue(MEMBER_SEARCH_MAX_RESULTS + 10);
    const { items } = await service.searchMembersResearchFocusAreas({ search: 'a' });
    expect(items.map((item) => item.count)).toEqual(AREAS.map(() => MEMBER_SEARCH_MAX_RESULTS));
    const uncapped = await service.searchMembersResearchFocusAreas({ search: '  ' });
    expect(uncapped.items[0].count).toBe(MEMBER_SEARCH_MAX_RESULTS + 10);
  });

  it('ignores the selected areas and always counts the researchers collection', async () => {
    const { service } = build();
    const all = await service.searchMembersResearchFocusAreas({});
    expect(await service.searchMembersResearchFocusAreas({ researchFocusAreas: ['Public Goods'] })).toEqual(all);
    expect(await service.searchMembersResearchFocusAreas({ collection: 'plStaff' })).toEqual(all);
  });

  it('counts each area over the where /members-search lists for the same filters', async () => {
    const { service, prisma } = build();
    const filters: MemberSearchFilters = { search: 'a', page: 2, limit: 1, sort: 'name:desc' };
    await service.searchMembersResearchFocusAreas(filters);
    const listWhere = await memberSearchWhere(rawQueryPrisma(), { ...filters, collection: 'researchers' });
    const first = (prisma.member.count.mock.calls[0] as any)[0].where;
    expect(stripDates(first.AND[0])).toEqual(stripDates(listWhere));
  });
});

function rawQueryPrisma() {
  return { $queryRaw: jest.fn(async () => []) } as any;
}

// Two wheres built a few ms apart differ only in their `now`; compare them without the dates.
function stripDates(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item) => (typeof item === 'string' && /^\d{4}-\d\d-\d\dT/.test(item) ? 'date' : item))
  );
}

/**
 * Evaluates the subset of a Prisma where these builders use against an in-memory record, so the tests check which
 * members match rather than the shape of the where.
 */
function matches(record: any, where: any): boolean {
  if (where === undefined) {
    return true;
  }
  return Object.entries(where).every(([key, condition]) => matchesKey(record, key, condition));
}

function matchesKey(record: any, key: string, condition: any): boolean {
  if (key === 'AND') {
    return [condition].flat().every((item) => matches(record, item));
  }
  if (key === 'OR') {
    return condition.some((item: any) => matches(record, item));
  }
  if (key === 'NOT') {
    return ![condition].flat().some((item) => matches(record, item));
  }
  const value = record?.[key];
  if (Array.isArray(value)) {
    if (Object.keys(condition).join() !== 'some') {
      throw new Error(`Unsupported list filter ${Object.keys(condition).join()}`);
    }
    return value.some((item) => matches(item, condition.some));
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return matches(value, condition);
  }
  return matchesScalar(value, condition);
}

function matchesScalar(value: any, condition: any): boolean {
  if (condition === null || typeof condition !== 'object' || condition instanceof Date) {
    return value === condition;
  }
  const fold = (item: any) =>
    condition.mode === 'insensitive' && typeof item === 'string' ? item.toLowerCase() : item;
  return Object.entries(condition).every(([operator, operand]: [string, any]) => {
    if (operator === 'mode') {
      return true;
    }
    if (operator === 'in') {
      return value !== null && value !== undefined && operand.map(fold).includes(fold(value));
    }
    if (operator === 'equals') {
      return fold(value) === fold(operand);
    }
    if (operator === 'contains') {
      return typeof value === 'string' && fold(value).includes(fold(operand));
    }
    if (operator === 'not') {
      return value !== null && value !== undefined && !matchesScalar(value, operand);
    }
    if (operator === 'gte') {
      return value !== null && value !== undefined && value >= operand;
    }
    throw new Error(`Unsupported operator ${operator}`);
  });
}
