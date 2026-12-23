// MembersService's import chain reaches the `ai` / `@ai-sdk/*` packages (untranspiled ESM
// this jest config can't parse); stub them like team-viewers.controller.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());

import { Prisma, TeamStatus } from '@prisma/client';
import { MembersService } from './members.service';
import { memberSearchWhere } from './member-search-where';
import { directoryListedMemberWhere } from './member-visibility';
import { investorMemberWhere } from './member-investor-where';
import { MEMBER_SEARCH_MAX_RESULTS } from './member-search.constants';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../teams/team-public-visibility';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';

interface Counts {
  members: number;
  scheduleMeetingSum: number | null;
  teams: number;
  projects: number;
}

const FILTERS = { roles: ['Founder', 'Co-founder & CEO'], search: 'K', isRecent: 'true' as unknown as boolean };

describe('MembersService.searchMembersStats', () => {
  const build = (counts: Counts, rawIds: { id: number }[] = []) => {
    const prisma = {
      member: {
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => counts.members),
        aggregate: jest.fn(async () => ({ _sum: { scheduleMeetingCount: counts.scheduleMeetingSum } })),
      },
      team: { count: jest.fn(async () => counts.teams) },
      project: { count: jest.fn(async () => counts.projects) },
      $queryRaw: jest.fn(async () => rawIds),
    };
    const service = Object.create(MembersService.prototype) as MembersService;
    Object.assign(service, { prisma });
    return { service, prisma };
  };
  const firstArg = (mock: jest.Mock) => (mock.mock.calls[0] as any)[0];

  it('returns the counts for the filtered set', async () => {
    const { service } = build({ members: 5, scheduleMeetingSum: 17, teams: 5, projects: 9 });
    expect(await service.searchMembersStats(FILTERS)).toEqual({
      members: 5,
      teams: 5,
      officeHoursHeld: 17,
      projects: 9,
    });
  });

  it('counts the same where searchMembers lists, so members equals its total', async () => {
    const stats = build({ members: 5, scheduleMeetingSum: 17, teams: 5, projects: 9 });
    const search = build({ members: 5, scheduleMeetingSum: 0, teams: 0, projects: 0 });
    const { members } = await stats.service.searchMembersStats({ ...FILTERS, page: 2, limit: 1, sort: 'name:desc' });
    const { total } = await search.service.searchMembers(FILTERS);

    const statsWhere = firstArg(stats.prisma.member.count).where;
    expect(statsWhere).toEqual(firstArg(search.prisma.member.count).where);
    expect(statsWhere.AND[0]).toEqual(directoryListedMemberWhere());
    expect(firstArg(stats.prisma.member.aggregate)).toEqual({
      where: statsWhere,
      _sum: { scheduleMeetingCount: true },
    });
    expect(members).toBe(total);
  });

  it('counts only visible main teams of the set', async () => {
    const { service, prisma } = build({ members: 2, scheduleMeetingSum: 0, teams: 1, projects: 0 });
    await service.searchMembersStats(FILTERS);
    const where = firstArg(prisma.member.count).where;
    expect(firstArg(prisma.team.count)).toEqual({
      where: {
        AND: [
          PUBLICLY_VISIBLE_TEAM_WHERE,
          { status: { not: TeamStatus.INACTIVE } },
          { teamMemberRoles: { some: { mainTeam: true, member: where } } },
        ],
      },
    });
  });

  it('counts each project once, skipping deleted and inactive projects', async () => {
    const { service, prisma } = build({ members: 2, scheduleMeetingSum: 0, teams: 0, projects: 3 });
    await service.searchMembersStats(FILTERS);
    const where = firstArg(prisma.member.count).where;
    expect(firstArg(prisma.project.count)).toEqual({
      where: { isDeleted: false, status: 'ACTIVE', contributions: { some: { member: where } } },
    });
  });

  it('caps members at the list total cap when a search term is set', async () => {
    const counts = { members: MEMBER_SEARCH_MAX_RESULTS + 200, scheduleMeetingSum: 0, teams: 0, projects: 0 };
    const withSearch = build(counts);
    const { members } = await withSearch.service.searchMembersStats({ search: 'a' });
    const { total } = await build(counts).service.searchMembers({ search: 'a' });
    expect(members).toBe(MEMBER_SEARCH_MAX_RESULTS);
    expect(members).toBe(total);
    expect((await build(counts).service.searchMembersStats({ search: '  ' })).members).toBe(counts.members);
  });

  it('returns zeros for an empty set', async () => {
    const { service } = build({ members: 0, scheduleMeetingSum: null, teams: 0, projects: 0 });
    expect(await service.searchMembersStats(FILTERS)).toEqual({
      members: 0,
      teams: 0,
      officeHoursHeld: 0,
      projects: 0,
    });
  });
});

describe('memberSearchWhere raw-SQL lookups', () => {
  const prismaWith = (ids: number[]) => ({ $queryRaw: jest.fn(async () => ids.map((id) => ({ id }))) });

  it('adds the members whose office-hours topics or custom skills match', async () => {
    const prisma = prismaWith([7]);
    const where = await memberSearchWhere(prisma as any, { topics: 'IPFS' as unknown as string[] });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    expect((where.AND as object[])[1]).toEqual({
      OR: [
        { skills: { some: { title: { in: ['IPFS'], mode: 'insensitive' } } } },
        { experiences: { some: { title: { in: ['IPFS'], mode: 'insensitive' } } } },
        { id: { in: [7, 7, 7] } },
      ],
    });
  });

  it('matches nobody when no investment focus matches', async () => {
    const where = await memberSearchWhere(prismaWith([]) as any, { investmentFocus: ['AI'] });
    expect((where.AND as object[])[1]).toEqual({ id: { in: [] } });
  });
});

describe('memberSearchWhere for every filter', () => {
  const NOW = new Date('2026-12-09T12:00:00Z');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    delete process.env.RECENT_RECORD_DURATION_IN_DAYS;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // The where `searchMembers` built before it moved to `memberSearchWhere` (9010a3508), as a literal.
  it('equals what searchMembers built before the move', async () => {
    const $queryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ id: 1 }])
      .mockResolvedValueOnce([{ id: 2 }])
      .mockResolvedValueOnce([{ id: 3 }])
      .mockResolvedValueOnce([{ id: 9 }]);
    const where = await memberSearchWhere({ $queryRaw } as any, {
      hasOfficeHours: true,
      topics: ['IPFS'],
      roles: ['Founder'],
      search: ' Ada ',
      isInvestor: true,
      investorType: ['ANGEL'],
      minTypicalCheckSize: 100,
      maxTypicalCheckSize: 500,
      investmentFocus: ['AI'],
      isPortCoFounder: 'true' as unknown as boolean,
      isRecent: 'true' as unknown as boolean,
    });
    expect(where).toEqual({
      AND: [
        directoryListedMemberWhere(),
        { AND: [{ officeHours: { not: null } }, { officeHours: { not: '' } }] },
        {
          OR: [
            { skills: { some: { title: { in: ['IPFS'], mode: 'insensitive' } } } },
            { experiences: { some: { title: { in: ['IPFS'], mode: 'insensitive' } } } },
            { id: { in: [1, 2, 3] } },
          ],
        },
        {
          OR: [
            { teamMemberRoles: { some: { role: { in: ['Founder'], mode: 'insensitive' } } } },
            { experiences: { some: { title: { in: ['Founder'], mode: 'insensitive' } } } },
            { projectContributions: { some: { role: { in: ['Founder'], mode: 'insensitive' } } } },
          ],
        },
        {
          OR: [
            { name: { contains: 'Ada', mode: 'insensitive' } },
            { teamMemberRoles: { some: { team: { name: { contains: 'Ada', mode: 'insensitive' } } } } },
          ],
        },
        investorMemberWhere(),
        { investorProfile: { type: { in: ['ANGEL'] } } },
        { investorProfile: { typicalCheckSize: { gte: 100, lte: 500 } } },
        { id: { in: [9] } },
        {
          teamMemberRoles: {
            some: {
              teamLead: true,
              team: {
                accessLevel: { not: 'L0' },
                communityAffiliations: { some: { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION } },
              },
            },
          },
        },
        {
          createdAt: { gte: new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000) },
          NOT: { policyAssignmentsV2: { some: { policy: { code: 'job_aspirant' } } } },
        },
      ],
    });
  });

  it('sends topic and investment-focus values as parameters, not SQL text', async () => {
    const $queryRaw = jest.fn(async () => []);
    await memberSearchWhere({ $queryRaw } as any, { topics: ["O'Reilly"], investmentFocus: ["O'Reilly"] });
    const queries = $queryRaw.mock.calls.map((call: unknown[]) => {
      const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
      return Prisma.sql(strings, ...values);
    });
    expect(queries).toHaveLength(4);
    for (const query of queries) {
      expect(query.sql).not.toContain('Reilly');
      expect(query.values).toEqual(["%O'Reilly%"]);
    }
    expect(queries.slice(0, 3).map((query) => query.sql.match(/unnest\("(\w+)"\)/)?.[1])).toEqual([
      'ohInterest',
      'ohHelpWith',
      'customSkills',
    ]);
  });
});
