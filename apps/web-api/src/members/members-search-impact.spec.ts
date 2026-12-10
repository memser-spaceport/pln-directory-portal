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

import { Prisma } from '@prisma/client';
import { MemberFilterQueryParams } from '@protocol-labs-network/contracts';
import { MembersService } from './members.service';
import { MemberSearchFilters } from './member-search-filters';

interface Row {
  uid: string;
  name: string;
}

const ROWS: Row[] = [
  { uid: 'uid-ada', name: 'Ada' },
  { uid: 'uid-bob', name: 'Bob' },
  { uid: 'uid-cy', name: 'Cy' },
];
const IMPACT_ORDER = ['uid-cy', 'uid-ada', 'uid-bob'];

describe('MembersService.searchMembers sort=impact:desc', () => {
  const build = () => {
    const findMany = jest.fn(async (args: any) => {
      if (args.where?.uid?.in) {
        return ROWS.filter((row) => args.where.uid.in.includes(row.uid));
      }
      const rows = args.select?.uid && Object.keys(args.select).length === 1 ? ROWS.map(({ uid }) => ({ uid })) : ROWS;
      return rows.slice(args.skip ?? 0, (args.skip ?? 0) + (args.take ?? rows.length));
    });
    const count = jest.fn(async () => ROWS.length);
    const $queryRaw = jest.fn(async (...call: unknown[]) => {
      const values = call.slice(1) as any[];
      const offset = Number(values[values.length - 2]);
      const limit = Number(values[values.length - 1]);
      return IMPACT_ORDER.slice(offset, offset + limit).map((uid) => ({ uid }));
    });
    const service = Object.create(MembersService.prototype) as MembersService;
    Object.assign(service, { prisma: { member: { findMany, count }, $queryRaw } });
    return { service, findMany, count, $queryRaw };
  };
  const search = (service: MembersService, filters: MemberSearchFilters) => service.searchMembers(filters);
  const uidsOf = (result: Awaited<ReturnType<MembersService['searchMembers']>>) =>
    result.members.map((member: any) => member.uid);

  it('lists the page in impact order', async () => {
    const { service } = build();
    const result = await search(service, { sort: 'impact:desc' });
    expect(uidsOf(result)).toEqual(IMPACT_ORDER);
  });

  it('pages in impact order with the same total and hasMore as the name sort', async () => {
    const impact = await search(build().service, { sort: 'impact:desc', page: 1, limit: 2 });
    const byName = await search(build().service, { sort: 'name:asc', page: 1, limit: 2 });
    expect(uidsOf(impact)).toEqual(['uid-cy', 'uid-ada']);
    expect({ total: impact.total, hasMore: impact.hasMore }).toEqual({ total: byName.total, hasMore: byName.hasMore });
    const second = await search(build().service, { sort: 'impact:desc', page: 2, limit: 2 });
    expect(uidsOf(second)).toEqual(['uid-bob']);
    expect(second.hasMore).toBe(false);
  });

  it('returns the same set as the name sort', async () => {
    const impact = await search(build().service, { sort: 'impact:desc', limit: 100 });
    const byName = await search(build().service, { limit: 100 });
    expect([...uidsOf(impact)].sort()).toEqual([...uidsOf(byName)].sort());
  });

  it('orders only the members the shared where matches', async () => {
    const { service, findMany, $queryRaw } = build();
    await search(service, { sort: 'impact:desc', roles: ['Founder'] });
    const matchingCall = findMany.mock.calls.find(([args]) => args.select?.uid && !args.where?.uid);
    expect(JSON.stringify(matchingCall?.[0].where)).toContain('Founder');
    const [strings, ...values] = $queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(Prisma.sql(strings, ...values).values).toContainEqual(['uid-ada', 'uid-bob', 'uid-cy']);
  });

  it('keeps the name order when sort is absent', async () => {
    const { service, findMany, $queryRaw } = build();
    await search(service, {});
    expect(findMany.mock.calls[0][0].orderBy).toEqual({ name: 'asc' });
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it('ranks by relevance when a search term is set, ignoring impact', async () => {
    const { service, $queryRaw } = build();
    const result = await search(service, { sort: 'impact:desc', search: 'Bob' });
    expect($queryRaw).not.toHaveBeenCalled();
    expect(uidsOf(result)[0]).toBe('uid-bob');
  });
});

describe('MemberFilterQueryParams sort', () => {
  it.each(['name:asc', 'name:desc', 'impact:desc'])('accepts %s', (sort) => {
    expect(MemberFilterQueryParams.parse({ sort }).sort).toBe(sort);
  });

  it('rejects other values', () => {
    expect(() => MemberFilterQueryParams.parse({ sort: 'impact:asc' })).toThrow();
  });
});
