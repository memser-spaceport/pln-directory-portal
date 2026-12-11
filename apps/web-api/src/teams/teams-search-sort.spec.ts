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

import { TeamFilterQueryParams } from '@protocol-labs-network/contracts';
import { TeamsService } from './teams.service';

type Filters = Parameters<TeamsService['searchTeams']>[0];

describe('TeamsService.searchTeams sort', () => {
  const orderByFor = async (filters: Filters) => {
    const findMany = jest.fn(async () => []);
    const service = Object.create(TeamsService.prototype) as TeamsService;
    Object.assign(service, {
      prisma: { team: { findMany, count: jest.fn(async () => 0) } },
      logger: { info: jest.fn(), error: jest.fn() },
    });
    await service.searchTeams(filters);
    return (findMany.mock.calls[0] as any)[0].orderBy;
  };

  it.each([
    [undefined, [{ priority: 'asc' }, { uid: 'asc' }]],
    ['name:asc', [{ name: 'asc' }, { uid: 'asc' }]],
    ['name:desc', [{ name: 'desc' }, { uid: 'asc' }]],
  ] as const)('orders sort=%p by %j', async (sort, orderBy) => {
    expect(await orderByFor({ sort })).toEqual(orderBy);
  });
});

describe('TeamFilterQueryParams sort', () => {
  it.each(['name:asc', 'name:desc'])('accepts %s', (sort) => {
    expect(TeamFilterQueryParams.parse({ sort }).sort).toBe(sort);
  });

  it.each(['impact:desc', 'priority:asc'])('rejects %s', (sort) => {
    expect(() => TeamFilterQueryParams.parse({ sort })).toThrow();
  });
});
