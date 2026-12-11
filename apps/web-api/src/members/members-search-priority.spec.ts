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
const PRIORITY_ORDER = ['uid-cy', 'uid-ada', 'uid-bob'];

describe('MembersService.searchMembers sort=priority:asc', () => {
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
      return PRIORITY_ORDER.slice(offset, offset + limit).map((uid) => ({ uid }));
    });
    const service = Object.create(MembersService.prototype) as MembersService;
    Object.assign(service, { prisma: { member: { findMany, count }, $queryRaw } });
    return { service, findMany, count, $queryRaw };
  };
  const search = (service: MembersService, filters: MemberSearchFilters) => service.searchMembers(filters);
  const uidsOf = (result: Awaited<ReturnType<MembersService['searchMembers']>>) =>
    result.members.map((member: any) => member.uid);

  it('lists the page in the order the priority query gives', async () => {
    const { service } = build();
    const result = await search(service, { sort: 'priority:asc' });
    expect(uidsOf(result)).toEqual(PRIORITY_ORDER);
  });

  it('pages with the same total and hasMore as the name sort', async () => {
    const first = await search(build().service, { sort: 'priority:asc', page: 1, limit: 2 });
    const byName = await search(build().service, { sort: 'name:asc', page: 1, limit: 2 });
    expect(uidsOf(first)).toEqual(['uid-cy', 'uid-ada']);
    expect({ total: first.total, hasMore: first.hasMore }).toEqual({ total: byName.total, hasMore: byName.hasMore });
    const second = await search(build().service, { sort: 'priority:asc', page: 2, limit: 2 });
    expect(uidsOf(second)).toEqual(['uid-bob']);
    expect(second.hasMore).toBe(false);
  });

  it('returns the same set as the name sort', async () => {
    const byPriority = await search(build().service, { sort: 'priority:asc', limit: 100 });
    const byName = await search(build().service, { limit: 100 });
    expect([...uidsOf(byPriority)].sort()).toEqual([...uidsOf(byName)].sort());
  });

  it('orders only the members the shared where matches', async () => {
    const { service, findMany, $queryRaw } = build();
    await search(service, { sort: 'priority:asc', roles: ['Founder'] });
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

  it('ranks by relevance, then name, when a search term is set', async () => {
    const { service, findMany, $queryRaw } = build();
    const result = await search(service, { sort: 'priority:asc', search: 'Bob' });
    expect($queryRaw).not.toHaveBeenCalled();
    expect(findMany.mock.calls[0][0].orderBy).toEqual({ name: 'asc' });
    expect(uidsOf(result)[0]).toBe('uid-bob');
  });
});

describe('MemberFilterQueryParams sort', () => {
  it.each(['name:asc', 'name:desc', 'priority:asc'])('accepts %s', (sort) => {
    expect(MemberFilterQueryParams.parse({ sort }).sort).toBe(sort);
  });

  it.each(['impact:desc', 'priority:desc'])('rejects %s', (sort) => {
    expect(() => MemberFilterQueryParams.parse({ sort })).toThrow();
  });
});
