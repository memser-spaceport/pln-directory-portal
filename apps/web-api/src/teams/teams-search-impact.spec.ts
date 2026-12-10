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

import { Prisma } from '@prisma/client';
import { TeamFilterQueryParams } from '@protocol-labs-network/contracts';
import { TeamsService } from './teams.service';

interface Row {
  uid: string;
  name: string;
}

const ROWS: Row[] = [
  { uid: 'team-ada', name: 'Ada' },
  { uid: 'team-bob', name: 'Bob' },
  { uid: 'team-cy', name: 'Cy' },
];
const IMPACT_ORDER = ['team-cy', 'team-ada', 'team-bob'];
const FOLLOWED = ['team-bob'];

type Filters = Parameters<TeamsService['searchTeams']>[0];
type Options = Parameters<TeamsService['searchTeams']>[1];

describe('TeamsService.searchTeams sort=impact:desc', () => {
  const build = () => {
    const findMany = jest.fn(async (args: any) => {
      if (args.where?.uid?.in) {
        return ROWS.filter((row) => args.where.uid.in.includes(row.uid));
      }
      const rows = args.select?.uid && Object.keys(args.select).length === 1 ? ROWS.map(({ uid }) => ({ uid })) : ROWS;
      return rows.slice(args.skip ?? 0, (args.skip ?? 0) + (args.take ?? rows.length));
    });
    const count = jest.fn(async (args: any) => (JSON.stringify(args.where).includes(FOLLOWED[0]) ? 1 : ROWS.length));
    const $queryRaw = jest.fn(async (...call: unknown[]) => {
      const values = call.slice(1) as any[];
      const offset = Number(values[values.length - 2]);
      const limit = Number(values[values.length - 1]);
      return IMPACT_ORDER.slice(offset, offset + limit).map((uid) => ({ uid }));
    });
    const service = Object.create(TeamsService.prototype) as TeamsService;
    Object.assign(service, {
      prisma: { team: { findMany, count }, $queryRaw },
      logger: { info: jest.fn(), error: jest.fn() },
    });
    return { service, findMany, count, $queryRaw };
  };
  const search = (service: TeamsService, filters: Filters, options?: Options) => service.searchTeams(filters, options);
  const uidsOf = (result: Awaited<ReturnType<TeamsService['searchTeams']>>) => result.teams.map((team) => team.uid);

  it('lists the page in impact order', async () => {
    const { service } = build();
    const result = await search(service, { sort: 'impact:desc' });
    expect(uidsOf(result)).toEqual(IMPACT_ORDER);
  });

  it('pages in impact order with the same total, followingTotal and hasMore as the priority order', async () => {
    const options = { followedTeamUids: FOLLOWED };
    const impact = await search(build().service, { sort: 'impact:desc', page: 1, limit: 2 }, options);
    const byPriority = await search(build().service, { page: 1, limit: 2 }, options);
    expect(uidsOf(impact)).toEqual(['team-cy', 'team-ada']);
    const totals = (result: typeof impact) => ({
      total: result.total,
      followingTotal: result.followingTotal,
      hasMore: result.hasMore,
    });
    expect(totals(impact)).toEqual(totals(byPriority));
    expect(impact.followingTotal).toBe(1);
    const second = await search(build().service, { sort: 'impact:desc', page: 2, limit: 2 }, options);
    expect(uidsOf(second)).toEqual(['team-bob']);
    expect(second.hasMore).toBe(false);
  });

  it('returns the same set as the priority order', async () => {
    const impact = await search(build().service, { sort: 'impact:desc', limit: 100 });
    const byPriority = await search(build().service, { limit: 100 });
    expect([...uidsOf(impact)].sort()).toEqual([...uidsOf(byPriority)].sort());
  });

  it('orders only the teams the shared where matches, search term and restriction included', async () => {
    const { service, findMany, $queryRaw } = build();
    await search(service, { sort: 'impact:desc', searchBy: 'Acme' }, { restrictToTeamUids: ['team-ada'] });
    const matchingCall = findMany.mock.calls.find(([args]) => args.select?.uid && !args.where?.uid);
    const where = JSON.stringify(matchingCall?.[0].where);
    expect(where).toContain('Acme');
    expect(where).toContain('team-ada');
    expect(where).toContain('"accessLevel":{"not":"L0"}');
    const [strings, ...values] = $queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(Prisma.sql(strings, ...values).values).toContainEqual(['team-ada', 'team-bob', 'team-cy']);
  });

  it('keeps the priority order when sort is absent', async () => {
    const { service, findMany, $queryRaw } = build();
    await search(service, {});
    expect(findMany.mock.calls[0][0].orderBy).toEqual([{ priority: 'asc' }, { uid: 'asc' }]);
    expect($queryRaw).not.toHaveBeenCalled();
  });
});

describe('TeamFilterQueryParams sort', () => {
  it.each(['name:asc', 'name:desc', 'impact:desc'])('accepts %s', (sort) => {
    expect(TeamFilterQueryParams.parse({ sort }).sort).toBe(sort);
  });

  it('rejects other values', () => {
    expect(() => TeamFilterQueryParams.parse({ sort: 'impact:asc' })).toThrow();
  });
});
