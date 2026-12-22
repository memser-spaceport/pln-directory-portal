// TeamsService's import chain reaches the `ai` / `@ai-sdk/*` packages (untranspiled ESM
// this jest config can't parse); stub them like teams-roster-authz.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());

import { Prisma, TeamStatus } from '@prisma/client';
import { apiNested } from '@protocol-labs-network/contracts';
import { TeamsService } from './teams.service';
import { teamSearchWhere } from './team-search-where';
import { directoryListedMemberWhere } from '../members/member-visibility';
import { DAY_IN_MS } from '../constants/time';

interface Counts {
  teams: number;
  members: number;
  projects: number;
  posts: number;
}

const NOW = new Date('2026-12-10T12:00:00Z');
const FILTERS = { fundingStage: 'Seed|Series A', searchBy: 'Acme', isRecent: 'true' };

type Filters = Parameters<TeamsService['searchTeams']>[0];
type Options = Parameters<TeamsService['searchTeams']>[1];

describe('TeamsService.searchTeamsStats', () => {
  const build = (counts: Counts) => {
    const prisma = {
      team: { findMany: jest.fn(async () => []), count: jest.fn(async () => counts.teams) },
      member: { count: jest.fn(async () => counts.members) },
      project: { count: jest.fn(async () => counts.projects) },
      teamNewsItem: { count: jest.fn(async () => counts.posts) },
      $queryRaw: jest.fn(async () => []),
    };
    const service = Object.create(TeamsService.prototype) as TeamsService;
    Object.assign(service, { prisma, logger: { info: jest.fn(), error: jest.fn() } });
    return { service, prisma };
  };
  const firstArg = (mock: jest.Mock) => (mock.mock.calls[0] as any)[0];
  const stats = async (options?: Options) => {
    const built = build({ teams: 4, members: 11, projects: 6, posts: 3 });
    const result = await built.service.searchTeamsStats(FILTERS as Filters, options);
    return { ...built, result, where: firstArg(built.prisma.team.count).where };
  };

  beforeEach(() => {
    jest.useFakeTimers('modern');
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns each figure for the filtered set', async () => {
    const { result } = await stats();
    expect(result).toEqual({ teams: 4, members: 11, projects: 6, postsThisMonth: 3 });
  });

  it.each<[string, Options]>([
    ['anonymous', undefined],
    ['followingOnly', { restrictToTeamUids: ['team-a'], followedTeamUids: ['team-a'] }],
    ['an admin asking for inactive teams', { statusFilter: 'INACTIVE' }],
    ['an admin asking for all statuses', { statusFilter: 'ALL' }],
  ])('counts the same where searchTeams lists, so teams equals its total (%s)', async (_, options) => {
    const counted = await stats(options);
    const listed = build({ teams: 4, members: 0, projects: 0, posts: 0 });
    const { total } = await listed.service.searchTeams(FILTERS as Filters, options);
    expect(counted.where).toEqual(firstArg(listed.prisma.team.count).where);
    expect(counted.where.AND[0].accessLevel).toEqual({ not: 'L0' });
    expect(counted.result.teams).toBe(total);
  });

  it('keeps the followingOnly restriction in every figure', async () => {
    const { prisma, where } = await stats({ restrictToTeamUids: ['team-a'] });
    expect(where.AND).toContainEqual({ uid: { in: ['team-a'] } });
    expect(JSON.stringify(firstArg(prisma.member.count))).toContain('team-a');
    expect(JSON.stringify(firstArg(prisma.project.count))).toContain('team-a');
    expect(JSON.stringify(firstArg(prisma.teamNewsItem.count))).toContain('team-a');
  });

  it('counts listed members with a current role on the set, so past roles are left out', async () => {
    const { prisma, where } = await stats();
    expect(firstArg(prisma.member.count)).toEqual({
      where: {
        AND: [
          directoryListedMemberWhere(),
          { teamMemberRoles: { some: { team: where, OR: [{ endDate: null }, { endDate: { gte: NOW } }] } } },
        ],
      },
    });
  });

  it('counts each project the set maintains or helps with once, skipping deleted and inactive projects', async () => {
    const { prisma, where } = await stats();
    expect(firstArg(prisma.project.count)).toEqual({
      where: {
        isDeleted: false,
        status: 'ACTIVE',
        OR: [{ maintainingTeam: where }, { contributingTeams: { some: where } }],
      },
    });
  });

  it('counts news of the set dated in the last 30 days up to now, both ends included', async () => {
    const { prisma, where } = await stats();
    expect(firstArg(prisma.teamNewsItem.count)).toEqual({
      where: { team: where, eventDate: { gte: new Date(NOW.getTime() - 30 * DAY_IN_MS), lte: NOW } },
    });
  });

  it('returns zeros for an empty set', async () => {
    const { service } = build({ teams: 0, members: 0, projects: 0, posts: 0 });
    expect(await service.searchTeamsStats({ searchBy: 'nobody' })).toEqual({
      teams: 0,
      members: 0,
      projects: 0,
      postsThisMonth: 0,
    });
  });
});

// Pins the where to what `searchTeams` built before the where-building moved to `teamSearchWhere`.
describe('teamSearchWhere', () => {
  const logger = { info: jest.fn() };
  const prismaWith = (ids: number[]) => ({
    $queryRaw: jest.fn<Promise<{ id: number }[]>, unknown[]>(async () => ids.map((id) => ({ id }))),
  });

  it('builds every filter as before', async () => {
    const where = await teamSearchWhere({
      prisma: prismaWith([3]) as any,
      logger,
      filters: {
        isFund: 'false',
        plnFriend: 'true',
        searchBy: ' Acme ',
        membershipSources: 'A|B',
        communityAffiliations: 'PL Portfolio',
        focusAreas: 'Digital Human Rights',
        tags: 'DeSci|BCI',
        fundingStage: 'Seed',
        minTypicalCheckSize: '1000',
        maxTypicalCheckSize: 0,
        tiers: '4,x',
        priorities: 'na,7,2',
        investmentFocus: 'AI' as unknown as string[],
      },
      options: { restrictToTeamUids: [], statusFilter: 'ACTIVE' },
    });
    const titleIn = (values: string[]) => ({ in: values, mode: 'insensitive' });
    expect(where).toEqual({
      AND: [
        { accessLevel: { not: 'L0' }, status: { not: TeamStatus.INACTIVE } },
        { isFund: false },
        { plnFriend: true },
        { name: { contains: 'Acme', mode: 'insensitive' } },
        { membershipSources: { some: { title: titleIn(['A', 'B']) } } },
        { communityAffiliations: { some: { title: titleIn(['PL Portfolio']) } } },
        { teamFocusAreas: { some: { ancestorArea: { title: titleIn(['Digital Human Rights']) } } } },
        { industryTags: { some: { title: titleIn(['DeSci', 'BCI']) } } },
        { fundingStage: { title: titleIn(['Seed']) } },
        { investorProfile: { typicalCheckSize: { gte: 1000 } } },
        { OR: [{ tier: { in: [4] } }, { priority: { in: [99, 2] } }] },
        { id: { in: [3] } },
        { uid: { in: [] } },
      ],
    });
  });

  it('sends investment focus values as parameters', async () => {
    const prisma = prismaWith([]);
    const where = await teamSearchWhere({ prisma: prisma as any, logger, filters: { investmentFocus: ["O'Reilly"] } });
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(Prisma.sql(strings, ...values).values).toEqual(["%O'Reilly%"]);
    expect((where.AND as object[])[1]).toEqual({ id: { in: [] } });
  });

  it.each<[string, 'INACTIVE' | 'ALL', object]>([
    ['inactive only', 'INACTIVE', { accessLevel: { not: 'L0' }, status: TeamStatus.INACTIVE }],
    ['every status', 'ALL', { accessLevel: { not: 'L0' } }],
  ])('keeps L0 out for %s', async (_, statusFilter, base) => {
    const where = await teamSearchWhere({
      prisma: prismaWith([]) as any,
      logger,
      filters: {},
      options: { statusFilter },
    });
    expect(where).toEqual({ AND: [base] });
  });
});

describe('apiTeam.searchTeamsStats', () => {
  it('serves the counts at GET /v1/teams-search/stats with the teams-search query', () => {
    const route = apiNested.teams.searchTeamsStats;
    expect(route.method).toBe('GET');
    expect(route.path).toBe('/v1/teams-search/stats');
    expect(route.query).toBe(apiNested.teams.searchTeams.query);
    const body = { teams: 1, members: 2, projects: 3, postsThisMonth: 4 };
    expect((route.responses[200] as any).parse(body)).toEqual(body);
  });
});
