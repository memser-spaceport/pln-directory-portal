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

import { TeamStatus } from '@prisma/client';
import { TeamFilterQueryParams } from '@protocol-labs-network/contracts';
import { TeamsService } from './teams.service';
import { recentTeamWhere } from './team-recent-where';
import { DAY_IN_MS } from '../constants/time';

const NOW = new Date('2026-12-10T12:00:00Z').getTime();
const BASE = { accessLevel: { not: 'L0' }, status: { not: TeamStatus.INACTIVE } };

type Filters = Parameters<TeamsService['searchTeams']>[0];
type Options = Parameters<TeamsService['searchTeams']>[1];

describe('TeamsService.searchTeams isRecent', () => {
  const build = () => {
    const findMany = jest.fn(async () => []);
    const count = jest.fn(async () => 0);
    const service = Object.create(TeamsService.prototype) as TeamsService;
    Object.assign(service, {
      prisma: { team: { findMany, count }, $queryRaw: jest.fn(async () => []) },
      logger: { info: jest.fn(), error: jest.fn() },
    });
    return { service, count };
  };
  const whereConditions = async (filters: Record<string, unknown>, options?: Options) => {
    const { service, count } = build();
    await service.searchTeams(filters as Filters, options);
    return (count.mock.calls[0] as any)[0].where.AND as object[];
  };
  const recentWindow = (days: number) => ({ createdAt: { gte: new Date(NOW - days * DAY_IN_MS) } });

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    delete process.env.RECENT_RECORD_DURATION_IN_DAYS;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.RECENT_RECORD_DURATION_IN_DAYS;
  });

  it.each(['true', true])('adds the 30-day createdAt window for isRecent=%p', async (isRecent) => {
    expect(await whereConditions({ isRecent })).toEqual([BASE, recentWindow(30)]);
  });

  it.each([undefined, 'false', false])('adds nothing for isRecent=%p', async (isRecent) => {
    expect(await whereConditions({ isRecent })).toEqual([BASE]);
  });

  it('keeps a team created exactly 30 days ago and drops one a millisecond older', () => {
    const { createdAt } = recentTeamWhere() as { createdAt: { gte: Date } };
    expect(createdAt.gte.getTime()).toBe(NOW - 30 * DAY_IN_MS);
  });

  it('narrows the other filters instead of replacing them', async () => {
    const conditions = await whereConditions(
      { isRecent: 'true', isFund: 'true', searchBy: 'Acme', fundingStage: 'Seed|Series A' },
      { restrictToTeamUids: ['team-a'] }
    );
    expect(conditions).toEqual([
      BASE,
      { isFund: true },
      { name: { contains: 'Acme', mode: 'insensitive' } },
      { fundingStage: { title: { in: ['Seed', 'Series A'], mode: 'insensitive' } } },
      recentWindow(30),
      { uid: { in: ['team-a'] } },
    ]);
  });

  it('counts total and followingTotal over the recent set', async () => {
    const { service, count } = build();
    await service.searchTeams({ isRecent: 'true' }, { followedTeamUids: ['team-a'] });
    const [listCall, followingCall] = count.mock.calls as any[];
    expect(listCall[0].where.AND).toContainEqual(recentWindow(30));
    expect(followingCall[0].where).toEqual({ AND: [listCall[0].where, { uid: { in: ['team-a'] } }] });
  });

  it('uses RECENT_RECORD_DURATION_IN_DAYS for the window, like GET /v1/teams', async () => {
    process.env.RECENT_RECORD_DURATION_IN_DAYS = '7';
    expect(recentTeamWhere()).toEqual(recentWindow(7));
    expect(Object.create(TeamsService.prototype).buildRecentTeamsFilter({ isRecent: 'true' })).toEqual(recentWindow(7));
  });
});

describe('TeamFilterQueryParams isRecent', () => {
  it('accepts a boolean', () => {
    expect(TeamFilterQueryParams.parse({ isRecent: true }).isRecent).toBe(true);
  });
});
