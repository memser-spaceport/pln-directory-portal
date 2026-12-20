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

import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';
import { MembersService } from './members.service';
import { recentMemberWhere } from './member-recent-where';
import { investorMemberWhere } from './member-investor-where';
import { directoryListedMemberWhere } from './member-visibility';

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-09T12:00:00Z').getTime();

describe('MembersService.searchMembers isRecent', () => {
  const build = () => {
    const findMany = jest.fn(async () => []);
    const count = jest.fn(async () => 0);
    const service = Object.create(MembersService.prototype) as MembersService;
    Object.assign(service, { prisma: { member: { findMany, count } } });
    return { service, count };
  };
  const whereConditions = async (filters: Record<string, unknown>) => {
    const { service, count } = build();
    await service.searchMembers(filters as Parameters<MembersService['searchMembers']>[0]);
    return (count.mock.calls[0] as any)[0].where.AND as object[];
  };
  const notJobAspirant = { NOT: { policyAssignmentsV2: { some: { policy: { code: JOB_ASPIRANT_POLICY_CODE } } } } };
  const recentWindow = (days: number) => ({ createdAt: { gte: new Date(NOW - days * DAY_IN_MS) }, ...notJobAspirant });

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    delete process.env.RECENT_RECORD_DURATION_IN_DAYS;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.RECENT_RECORD_DURATION_IN_DAYS;
  });

  it.each(['true', true])(
    'adds the 30-day createdAt window without Job Aspirants for isRecent=%p',
    async (isRecent) => {
      expect(await whereConditions({ isRecent })).toEqual([directoryListedMemberWhere(), recentWindow(30)]);
    }
  );

  it.each([undefined, 'false', false])('adds nothing for isRecent=%p', async (isRecent) => {
    expect(await whereConditions({ isRecent })).toEqual([directoryListedMemberWhere()]);
  });

  it('narrows the other filters instead of replacing them', async () => {
    const conditions = await whereConditions({ isRecent: 'true', isInvestor: true, search: 'ada' });
    expect(conditions[0]).toEqual(directoryListedMemberWhere());
    expect(conditions).toContainEqual(investorMemberWhere());
    expect(conditions).toContainEqual(expect.objectContaining({ OR: expect.any(Array) }));
    expect(conditions[conditions.length - 1]).toEqual(recentWindow(30));
  });

  it('uses RECENT_RECORD_DURATION_IN_DAYS for the window, like GET /v1/members', async () => {
    process.env.RECENT_RECORD_DURATION_IN_DAYS = '7';
    expect(recentMemberWhere()).toEqual(recentWindow(7));
    expect(Object.create(MembersService.prototype).buildRecentMembersFilter({ isRecent: 'true' })).toEqual(
      recentWindow(7)
    );
  });
});
