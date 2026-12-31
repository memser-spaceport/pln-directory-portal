import { JobOpeningStatus } from '@prisma/client';
import {
  JobTeamGroupSchema,
  JobTeamSchema,
  JobsListQueryParams,
  JobsListResponseSchema,
  JobsListTeamGroupSchema,
} from 'libs/contracts/src/schema/job-opening';
import type { PrismaService } from '../shared/prisma.service';
import { resolveLiveMemberUidByEmail } from '../shared/resolve-live-member-uid.util';
import { PROTOCOL_LABS_TEAM_UID } from '../team-news/team-news-public-list.config';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import { buildTeamTypeWhere, HIDDEN_JOB_OPENING_STATUSES, JobOpeningsQueryService } from './job-openings-query.service';
import { isInAppApplyAvailable } from './pin-protocol-labs-team';

/**
 * `buildWhere` is private and every public method around it fans out into a dozen
 * Prisma calls, so it's reached by name with a stub client. Queries are pushed through
 * `JobsListQueryParams.parse` rather than hand-built, so these also cover the contract
 * half of the team filter — a `teamUid` the schema silently dropped would fail here.
 */
describe('JobOpeningsQueryService.buildWhere', () => {
  const service = new JobOpeningsQueryService({} as PrismaService);
  const buildWhere = (raw: Record<string, unknown>) =>
    service['buildWhere'](JobsListQueryParams.parse(raw)) as {
      status: unknown;
      inactiveAt: unknown;
      teamUid: unknown;
      AND?: Record<string, unknown>[];
    };

  it('keeps the team scope out of the top level so it cannot clobber `teamUid: not null`', () => {
    const where = buildWhere({ teamUid: 'team-1' });

    // Both must survive: the base excludes unlinked postings, the AND narrows to one team.
    expect(where.teamUid).toEqual({ not: null });
    expect(where.AND).toContainEqual({ teamUid: 'team-1', boardGroup: null });
  });

  it('still excludes closed and stale postings when scoped to a team', () => {
    const where = buildWhere({ teamUid: 'team-1' });

    expect(where.status).toEqual({ notIn: HIDDEN_JOB_OPENING_STATUSES });
    expect(where.inactiveAt).toBeNull();
    expect(HIDDEN_JOB_OPENING_STATUSES).toContain(JobOpeningStatus.CLOSED_ROLE_FILLED);
  });

  it('adds no team clause when teamUid is absent', () => {
    const where = buildWhere({});

    expect(where.AND).toBeUndefined();
    expect(where.teamUid).toEqual({ not: null });
  });

  it('composes with the other filters rather than replacing them', () => {
    const where = buildWhere({ teamUid: 'team-1', seniority: 'senior' });

    expect(where.AND).toContainEqual({ teamUid: 'team-1', boardGroup: null });
    expect(where.AND).toContainEqual({ seniority: { in: ['senior'] } });
  });

  it('scopes to one opening when jobUid is set, without clobbering the team-not-null base', () => {
    const where = buildWhere({ jobUid: 'role-1' });

    expect(where.teamUid).toEqual({ not: null });
    expect(where.AND).toContainEqual({ uid: 'role-1' });
  });

  it('composes jobUid with a team scope', () => {
    const where = buildWhere({ teamUid: 'team-1', jobUid: 'role-1' });

    expect(where.AND).toContainEqual({ teamUid: 'team-1', boardGroup: null });
    expect(where.AND).toContainEqual({ uid: 'role-1' });
  });

  it('survives facet overrides, because the team scope is not a facet', () => {
    const where = service['buildWhere'](JobsListQueryParams.parse({ teamUid: 'team-1', seniority: 'senior' }), {
      dropSeniority: true,
    }) as { AND?: Record<string, unknown>[] };

    expect(where.AND).toContainEqual({ teamUid: 'team-1', boardGroup: null });
    expect(where.AND).not.toContainEqual({ seniority: { in: ['senior'] } });
  });
});

describe('JobOpeningsQueryService.loadInterestStamps', () => {
  const groupBy = jest.fn();
  const findMany = jest.fn();
  const service = new JobOpeningsQueryService({
    jobOpeningInterest: { groupBy, findMany },
  } as unknown as PrismaService);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns empty maps without querying when there are no job uids', async () => {
    const result = await service['loadInterestStamps']([]);

    expect(groupBy).not.toHaveBeenCalled();
    expect(result.counts.size).toBe(0);
    expect(result.viewerInterested.size).toBe(0);
  });

  it('builds counts from groupBy and skips the viewer lookup when there is no viewer', async () => {
    groupBy.mockResolvedValue([{ jobOpeningUid: 'job-1', _count: { _all: 3 } }]);

    const result = await service['loadInterestStamps'](['job-1', 'job-2']);

    expect(groupBy).toHaveBeenCalledWith({
      by: ['jobOpeningUid'],
      where: { jobOpeningUid: { in: ['job-1', 'job-2'] } },
      _count: { _all: true },
    });
    expect(findMany).not.toHaveBeenCalled();
    expect(result.counts.get('job-1')).toBe(3);
    expect(result.viewerInterested.size).toBe(0);
  });

  it('marks the viewer-interested set from the viewer-scoped rows', async () => {
    groupBy.mockResolvedValue([{ jobOpeningUid: 'job-1', _count: { _all: 1 } }]);
    findMany.mockResolvedValue([{ jobOpeningUid: 'job-1' }]);

    const result = await service['loadInterestStamps'](['job-1'], 'member-1');

    expect(findMany).toHaveBeenCalledWith({
      where: { jobOpeningUid: { in: ['job-1'] }, memberUid: 'member-1' },
      select: { jobOpeningUid: true },
    });
    expect(result.viewerInterested.has('job-1')).toBe(true);
  });
});

describe('resolveLiveMemberUidByEmail', () => {
  const findUnique = jest.fn();
  const prisma = { member: { findUnique } } as unknown as PrismaService;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns undefined when no email is given', async () => {
    await expect(resolveLiveMemberUidByEmail(prisma, undefined)).resolves.toBeUndefined();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('returns undefined when the member is missing or deleted', async () => {
    findUnique.mockResolvedValueOnce(null);
    await expect(resolveLiveMemberUidByEmail(prisma, 'a@b.com')).resolves.toBeUndefined();

    findUnique.mockResolvedValueOnce({ uid: 'member-1', deletedAt: new Date() });
    await expect(resolveLiveMemberUidByEmail(prisma, 'a@b.com')).resolves.toBeUndefined();
  });

  it('returns the member uid for an active member', async () => {
    findUnique.mockResolvedValueOnce({ uid: 'member-1', deletedAt: null });

    await expect(resolveLiveMemberUidByEmail(prisma, 'a@b.com')).resolves.toBe('member-1');
  });
});

describe('JobTeamSchema inAppApplyAvailable', () => {
  const team = {
    uid: 'team-1',
    name: 'Airship',
    logoUrl: null,
    focusAreas: [],
    subFocusAreas: [],
    jobReferEmail: null as string | null,
    interestedInTeamCount: 0,
    viewerIsInterestedInTeam: false,
  };

  it('requires inAppApplyAvailable on the jobs-list team', () => {
    expect(JobTeamSchema.safeParse(team).success).toBe(false);
    expect(JobTeamSchema.safeParse({ ...team, inAppApplyAvailable: true }).success).toBe(true);
  });

  it('maps Protocol Labs availability from the job-refer email', () => {
    expect(isInAppApplyAvailable({ teamUid: PROTOCOL_LABS_TEAM_UID, name: 'Protocol Labs', jobReferEmail: null })).toBe(
      false
    );
    expect(
      isInAppApplyAvailable({
        teamUid: PROTOCOL_LABS_TEAM_UID,
        name: 'Protocol Labs',
        jobReferEmail: 'jobs@protocol.ai',
      })
    ).toBe(true);
    expect(isInAppApplyAvailable({ teamUid: team.uid, name: team.name, jobReferEmail: null })).toBe(true);
  });
});

describe('JobOpeningsQueryService.listCrawlIndex', () => {
  const row = (dates: { publishedAt?: string; postedDate?: string }) => ({
    uid: 'j1',
    updatedAt: new Date('2026-11-03T03:00:00.000Z'),
    publishedAt: dates.publishedAt ? new Date(dates.publishedAt) : null,
    postedDate: dates.postedDate ? new Date(dates.postedDate) : null,
    detectionDate: new Date('2026-09-01T00:00:00.000Z'),
  });

  it('returns uid, updatedAt and the posting date as lastModified for visible openings', async () => {
    const findMany = jest.fn().mockResolvedValue([row({ publishedAt: '2026-10-01T00:00:00.000Z' })]);
    const service = new JobOpeningsQueryService({ jobOpening: { findMany } } as unknown as PrismaService);

    await expect(service.listCrawlIndex()).resolves.toEqual({
      jobs: [{ uid: 'j1', updatedAt: '2026-11-03T03:00:00.000Z', lastModified: '2026-10-01T00:00:00.000Z' }],
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { notIn: HIDDEN_JOB_OPENING_STATUSES },
          inactiveAt: null,
          teamUid: { not: null },
        },
        select: { uid: true, updatedAt: true, publishedAt: true, postedDate: true, detectionDate: true },
      })
    );
  });

  // LAB-3094: the nightly sync rewrites updatedAt on every row, so it says nothing about the posting.
  it('falls back from publishedAt to postedDate to detectionDate, never to updatedAt', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue([row({ postedDate: '2026-08-15T00:00:00.000Z' }), { ...row({}), uid: 'j2' }]);
    const service = new JobOpeningsQueryService({ jobOpening: { findMany } } as unknown as PrismaService);

    const { jobs } = await service.listCrawlIndex();
    expect(jobs.map((job) => job.lastModified)).toEqual(['2026-08-15T00:00:00.000Z', '2026-09-01T00:00:00.000Z']);
  });
});

describe('JobOpeningsQueryService.findNewMatchesSince', () => {
  const since = new Date('2026-02-01T00:00:00.000Z');

  const call = async (sinceTs: Date | null) => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new JobOpeningsQueryService({ jobOpening: { findMany } } as unknown as PrismaService);
    await service.findNewMatchesSince(JobsListQueryParams.parse({ page: 1, limit: 50, sort: 'newest' }), sinceTs);
    return findMany.mock.calls[0][0] as {
      where: { AND?: unknown[] };
      orderBy: unknown;
      select: Record<string, unknown>;
    };
  };

  it('matches on publishedAt after the cursor and orders newest publication first', async () => {
    const args = await call(since);

    expect(args.where.AND).toContainEqual({ publishedAt: { gt: since } });
    expect(args.orderBy).toEqual({ publishedAt: 'desc' });
    expect(args.select.publishedAt).toBe(true);
  });

  it('never matches or orders on updatedAt', async () => {
    const args = await call(since);

    expect(JSON.stringify(args.where)).not.toContain('updatedAt');
    expect(JSON.stringify(args.orderBy)).not.toContain('updatedAt');
  });

  it('requires a publication time even without a cursor, so never-visible rows are excluded', async () => {
    const args = await call(null);

    expect(args.where.AND).toContainEqual({ publishedAt: { not: null } });
  });
});

/**
 * LAB-3514: the team type and pay filters. Queries go through
 * `JobsListQueryParams.parse`, so these also cover the contract half.
 */
describe('JobOpeningsQueryService.buildWhere team type and pay (LAB-3514)', () => {
  const service = new JobOpeningsQueryService({} as PrismaService);
  type Where = { status: unknown; inactiveAt: unknown; teamUid: unknown; AND?: Record<string, unknown>[] };
  const buildWhere = (raw: Record<string, unknown>, overrides = {}) =>
    service['buildWhere'](JobsListQueryParams.parse(raw), overrides) as Where;

  // A board group (boardGroup set) is always network.
  const PORTFOLIO = {
    boardGroup: null,
    team: { communityAffiliations: { some: { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION } } },
  };
  const NETWORK = {
    OR: [
      { boardGroup: { not: null } },
      { team: { communityAffiliations: { none: { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION } } } },
    ],
  };
  const PAY_180K_USD_YEAR = { payMin: { not: null }, payMax: { gte: 180000 }, payCurrency: 'USD', payPeriod: 'year' };

  it('narrows to portfolio teams by the PL Portfolio affiliation', () => {
    expect(PL_PORTFOLIO_COMMUNITY_AFFILIATION).toBe('PL Portfolio');
    expect(buildWhere({ teamType: 'portfolio' }).AND).toEqual([PORTFOLIO]);
    expect(buildTeamTypeWhere('portfolio')).toEqual(PORTFOLIO);
  });

  it('narrows to network teams: every team without the affiliation', () => {
    expect(buildWhere({ teamType: 'network' }).AND).toEqual([NETWORK]);
  });

  it('adds no team type or pay clause when they are absent', () => {
    expect(buildWhere({}).AND).toBeUndefined();
  });

  it('matches pay on payMax >= payMin in the same currency and period, with no conversion', () => {
    const where = buildWhere({ payMin: '180000', payCurrency: 'USD', payPeriod: 'year' });

    expect(where.AND).toEqual([PAY_180K_USD_YEAR]);
    expect(where.status).toEqual({ notIn: HIDDEN_JOB_OPENING_STATUSES });
    expect(where.inactiveAt).toBeNull();
    expect(where.teamUid).toEqual({ not: null });
  });

  it('drops each new filter only for its own override', () => {
    const raw = { teamType: 'portfolio', payMin: '180000', payCurrency: 'USD', payPeriod: 'year', seniority: 'Senior' };

    const teamTypeDropped = buildWhere(raw, { dropTeamType: true }).AND;
    expect(teamTypeDropped).not.toContainEqual(PORTFOLIO);
    expect(teamTypeDropped).toContainEqual(PAY_180K_USD_YEAR);

    const payDropped = buildWhere(raw, { dropPay: true }).AND;
    expect(payDropped).not.toContainEqual(PAY_180K_USD_YEAR);
    expect(payDropped).toContainEqual(PORTFOLIO);
    expect(payDropped).toContainEqual({ seniority: { in: ['Senior (L4)', 'Senior'] } });
  });

  it('combines pay, team type and windowDays with the other filters, the team scope and the date', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-04T00:00:00.000Z'));
    try {
      const where = buildWhere({
        teamType: 'portfolio',
        payMin: '180000',
        payCurrency: 'USD',
        payPeriod: 'year',
        windowDays: '7',
        teamUid: 'team-1',
        q: 'engineer',
        roleCategory: 'Engineering',
        sort: 'company_az',
      });
      const cutoff = new Date('2026-11-27T00:00:00.000Z');

      expect(where.AND).toEqual([
        { teamUid: 'team-1', boardGroup: null },
        expect.objectContaining({ OR: expect.any(Array) }),
        { roleCategory: { in: ['Engineering'] } },
        PORTFOLIO,
        PAY_180K_USD_YEAR,
        // The date stays postedDate ?? detectionDate.
        { OR: [{ postedDate: { gte: cutoff } }, { AND: [{ postedDate: null }, { detectionDate: { gte: cutoff } }] }] },
      ]);
    } finally {
      jest.useRealTimers();
    }
  });
});

/**
 * The pay rule applied to rows, the way Postgres applies the where above. This
 * proves the matrix of roles that match and roles that do not.
 */
describe('the pay filter on rows (LAB-3514)', () => {
  const service = new JobOpeningsQueryService({} as PrismaService);
  type Row = { payMin: number | null; payMax: number | null; payCurrency: string | null; payPeriod: string | null };
  type PayClause = { payMin: { not: null }; payMax: { gte: number }; payCurrency: string; payPeriod: string };
  const clause = (): PayClause =>
    (
      service['buildWhere'](JobsListQueryParams.parse({ payMin: '180000', payCurrency: 'USD', payPeriod: 'year' })) as {
        AND: PayClause[];
      }
    ).AND[0];
  const matches = (row: Row, where = clause()) =>
    row.payMin !== null &&
    row.payMax !== null &&
    row.payMax >= where.payMax.gte &&
    row.payCurrency === where.payCurrency &&
    row.payPeriod === where.payPeriod;
  const usdYear = { payMin: 150000, payMax: 200000, payCurrency: 'USD', payPeriod: 'year' };

  it('matches 150k-200k USD/year for a 180k USD/year minimum', () => {
    expect(matches(usdYear)).toBe(true);
    expect(matches({ ...usdYear, payMax: 180000 })).toBe(true);
  });

  it.each([
    ['another currency', { ...usdYear, payCurrency: 'EUR' }],
    ['another period', { ...usdYear, payPeriod: 'month' }],
    ['no pay', { payMin: null, payMax: null, payCurrency: null, payPeriod: null }],
    ['payMax below the minimum', { ...usdYear, payMax: 179999 }],
    ['a half-written range with no payMin', { ...usdYear, payMin: null }],
  ])('does not match %s', (_label, row) => {
    expect(matches(row as Row)).toBe(false);
  });
});

describe('JobsListQueryParams team type and pay (LAB-3514)', () => {
  it('accepts all three pay parameters together and coerces payMin', () => {
    expect(JobsListQueryParams.parse({ payMin: '0', payCurrency: 'USD', payPeriod: 'hour' })).toMatchObject({
      payMin: 0,
      payCurrency: 'USD',
      payPeriod: 'hour',
    });
  });

  it.each([
    [{ payMin: '1' }, ['payCurrency', 'payPeriod']],
    [{ payCurrency: 'USD' }, ['payMin', 'payPeriod']],
    [{ payMin: '1', payPeriod: 'year' }, ['payCurrency']],
    [{ payMin: '', payCurrency: 'USD', payPeriod: 'year' }, ['payMin']],
    [{ payMin: '180000', payCurrency: '', payPeriod: 'year' }, ['payCurrency']],
    [{ payMin: '1', payCurrency: 'USD', payPeriod: '' }, ['payPeriod']],
  ])('refuses a partial pay filter %j and names %j', (raw, missing) => {
    const result = JobsListQueryParams.safeParse(raw);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual(missing);
    }
  });

  const PAY = { payMin: '1', payCurrency: 'USD', payPeriod: 'year' };
  it.each([
    ['a negative payMin', { ...PAY, payMin: '-1' }, 'payMin'],
    ['a decimal payMin', { ...PAY, payMin: '1.5' }, 'payMin'],
    ['a word payMin', { ...PAY, payMin: 'abc' }, 'payMin'],
    ['a whitespace payMin', { ...PAY, payMin: ' ' }, 'payMin'],
    ['a repeated payMin', { ...PAY, payMin: ['1', '2'] }, 'payMin'],
    ['a lowercase currency', { ...PAY, payCurrency: 'usd' }, 'payCurrency'],
    ['a four-letter currency', { ...PAY, payCurrency: 'USDT' }, 'payCurrency'],
    ['an unknown period', { ...PAY, payPeriod: 'week' }, 'payPeriod'],
    ['an unknown team type', { teamType: 'partner' }, 'teamType'],
    ['a repeated team type', { teamType: ['portfolio', 'network'] }, 'teamType'],
  ])('refuses %s', (_label, raw, path) => {
    const result = JobsListQueryParams.safeParse(raw);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toContain(path);
    }
  });

  it('keeps a zero payMin', () => {
    expect(JobsListQueryParams.parse({ ...PAY, payMin: '0' }).payMin).toBe(0);
    expect(JobsListQueryParams.parse({ ...PAY, payMin: 0 }).payMin).toBe(0);
  });

  it('treats cleared filters as absent', () => {
    const raw = { teamType: '', payMin: '', payCurrency: '', payPeriod: '' };
    const cleared = JobsListQueryParams.parse(raw);
    for (const key of Object.keys(raw) as (keyof typeof raw)[]) {
      expect(cleared[key]).toBeUndefined();
    }
  });
});

describe('JobOpeningsQueryService.getFilters team type and pay facets (LAB-3514)', () => {
  const jobOpeningGroupBy = jest.fn();
  const jobOpeningFindMany = jest.fn();
  const service = new JobOpeningsQueryService({
    member: { findUnique: jest.fn() },
    jobOpening: { groupBy: jobOpeningGroupBy, findMany: jobOpeningFindMany, count: jest.fn() },
    teamFocusArea: { findMany: jest.fn().mockResolvedValue([]) },
    focusArea: { findMany: jest.fn().mockResolvedValue([]) },
  } as unknown as PrismaService);

  type GroupByArgs = { by: string[]; where: Record<string, unknown> & { AND?: unknown[] } };
  const calls = () => jobOpeningGroupBy.mock.calls.map((call) => call[0] as GroupByArgs);
  const callFor = (field: string) => {
    const args = calls().find((call) => call.by[0] === field);
    if (!args) throw new Error(`no groupBy for ${field}`);
    return args;
  };
  const PORTFOLIO = buildTeamTypeWhere('portfolio');
  const NETWORK = buildTeamTypeWhere('network');
  const PAY = { payMin: { not: null }, payMax: { gte: 180000 }, payCurrency: 'USD', payPeriod: 'year' };
  const ALL = { teamType: 'portfolio', payMin: '180000', payCurrency: 'USD', payPeriod: 'year', seniority: 'Senior' };

  beforeEach(() => {
    jest.clearAllMocks();
    jobOpeningFindMany.mockResolvedValue([]);
    jobOpeningGroupBy.mockImplementation(async (args: GroupByArgs) => {
      const { by, where } = args;
      if (by[0] === 'payCurrency') {
        return [
          { payCurrency: 'USD', payPeriod: 'year', _count: { _all: 10 } },
          { payCurrency: 'EUR', payPeriod: 'year', _count: { _all: 2 } },
          { payCurrency: 'EUR', payPeriod: 'month', _count: { _all: 1 } },
          // Not three uppercase letters: the filter would refuse it, so the facet hides it.
          { payCurrency: 'usd', payPeriod: 'hour', _count: { _all: 4 } },
          { payCurrency: 'US$', payPeriod: 'year', _count: { _all: 3 } },
        ];
      }
      if (by[0] === 'teamUid' && where.AND?.some((c) => JSON.stringify(c) === JSON.stringify(PORTFOLIO))) {
        return [
          { teamUid: 't1', _count: { _all: 100 } },
          { teamUid: 't2', _count: { _all: 48 } },
        ];
      }
      return [];
    });
  });

  const filters = (raw: Record<string, unknown>) => service.getFilters(JobsListQueryParams.parse(raw));

  it('returns both team types with zero counts included', async () => {
    const result = await filters({});

    expect(result.teamType).toEqual([
      { value: 'portfolio', count: 148 },
      { value: 'network', count: 0 },
    ]);
  });

  it('counts team types without the teamType filter but with every other filter', async () => {
    await filters(ALL);

    const teamTypeCalls = calls().filter(
      (args) =>
        args.by[0] === 'teamUid' &&
        // The facet appends its own value last. The focus tree also groups by
        // teamUid, but it keeps the caller's teamType in its original place.
        [PORTFOLIO, NETWORK].some(
          (t) => JSON.stringify(args.where.AND?.[args.where.AND.length - 1]) === JSON.stringify(t)
        )
    );
    expect(teamTypeCalls).toHaveLength(2);
    const [portfolio, network] = teamTypeCalls.map((args) => args.where.AND);
    expect(portfolio).toContainEqual(PORTFOLIO);
    expect(portfolio).not.toContainEqual(NETWORK);
    expect(network).toContainEqual(NETWORK);
    // Only the facet's own value: the caller's `portfolio` is dropped.
    expect(network).not.toContainEqual(PORTFOLIO);
    for (const and of [portfolio, network]) {
      expect(and).toContainEqual(PAY);
      expect(and).toContainEqual({ seniority: { in: ['Senior (L4)', 'Senior'] } });
    }
  });

  it('counts pay currencies and periods without the pay filter, on public pay ranges only', async () => {
    const result = await filters(ALL);

    expect(result.payCurrency).toEqual([
      { value: 'EUR', count: 3 },
      { value: 'USD', count: 10 },
    ]);
    expect(result.payPeriod).toEqual([
      { value: 'month', count: 1 },
      { value: 'year', count: 12 },
    ]);

    // One groupBy over currency and period pairs.
    const payCalls = calls().filter((call) => call.by.includes('payCurrency') || call.by.includes('payPeriod'));
    expect(payCalls.map((call) => call.by)).toEqual([['payCurrency', 'payPeriod']]);
    const [args] = payCalls;
    expect(args.where.AND).not.toContainEqual(PAY);
    expect(args.where.AND).toContainEqual(PORTFOLIO);
    expect(args.where.AND).toContainEqual({ seniority: { in: ['Senior (L4)', 'Senior'] } });
    // The same four parts toPublicPay needs before it shows a range.
    expect(args.where).toMatchObject({
      payMin: { not: null },
      payMax: { not: null },
      payCurrency: { not: null, notIn: [''] },
      payPeriod: { in: ['year', 'month', 'hour'] },
    });
  });

  it('keeps both new filters on the other facets', async () => {
    await filters(ALL);

    const seniority = callFor('seniority');
    expect(seniority.where.AND).toContainEqual(PORTFOLIO);
    expect(seniority.where.AND).toContainEqual(PAY);
    expect(seniority.where.AND).not.toContainEqual({ seniority: { in: ['Senior (L4)', 'Senior'] } });
  });
});

describe('JobOpeningsQueryService.listJobOpenings team type (LAB-3514)', () => {
  const role = {
    uid: 'job-1',
    teamUid: 'team-1',
    roleTitle: 'Engineer',
    roleCategory: 'Engineering',
    seniority: 'Senior',
    location: ['Remote'],
    workMode: 'remote',
    sourceLink: null,
    descriptionHtml: null,
    postedDate: new Date('2026-12-01T00:00:00.000Z'),
    detectionDate: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    department: null,
    payMin: 150000,
    payMax: 200000,
    payCurrency: 'USD',
    payPeriod: 'year',
    equityNote: null,
  };
  const team = (uid: string, portfolio: boolean) => ({
    uid,
    name: uid,
    jobReferEmail: null,
    hasInactiveLeadEmails: false,
    logo: null,
    communityAffiliations: portfolio ? [{ uid: 'aff-1' }] : [],
    jobOpenings: [{ ...role, uid: `${uid}-job`, teamUid: uid }],
  });

  const teamFindMany = jest.fn();
  const jobOpeningFindMany = jest.fn();
  const jobOpeningCount = jest.fn();
  const jobOpeningGroupBy = jest.fn();
  const service = new JobOpeningsQueryService({
    member: { findUnique: jest.fn() },
    team: { findMany: teamFindMany },
    jobOpening: { count: jobOpeningCount, findMany: jobOpeningFindMany, groupBy: jobOpeningGroupBy },
    teamFocusArea: { findMany: jest.fn().mockResolvedValue([]) },
    jobOpeningInterest: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
    teamInterest: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
  } as unknown as PrismaService);

  beforeEach(() => {
    jest.clearAllMocks();
    jobOpeningCount.mockResolvedValue(2);
    jobOpeningGroupBy.mockResolvedValue([
      { teamUid: 'a', boardGroup: null, _count: { _all: 1 } },
      { teamUid: 'b', boardGroup: null, _count: { _all: 1 } },
    ]);
    jobOpeningFindMany.mockResolvedValue([
      { ...role, uid: 'a-job', teamUid: 'a', team: { name: 'a' } },
      { ...role, uid: 'b-job', teamUid: 'b', team: { name: 'b' } },
    ]);
    teamFindMany.mockResolvedValue([team('a', true), team('b', false)]);
  });

  it('stamps each group team with its team type and matches the list schema', async () => {
    const result = await service.listJobOpenings(JobsListQueryParams.parse({}));

    expect(result.groups.map((group) => [group.team.uid, group.team.teamType])).toEqual([
      ['a', 'portfolio'],
      ['b', 'network'],
    ]);
    expect(JobsListResponseSchema.safeParse(result).success).toBe(true);
    const select = teamFindMany.mock.calls[0][0].select;
    expect(select.communityAffiliations).toEqual({
      where: { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION },
      select: { uid: true },
      take: 1,
    });
    const detail = await service.getJobOpening('a-job');
    expect(detail.team).not.toHaveProperty('teamType');
  });

  it.each([
    ['ada@example.com', 'jobs@example.com'],
    [undefined, null],
  ])('jobReferEmail for the viewer %s is %s, in-app apply is the same (LAB-3818)', async (viewer, expected) => {
    // The one team whose in-app apply depends on the address.
    const labs = { ...team('a', true), name: 'Protocol Labs', jobReferEmail: 'jobs@example.com' };
    teamFindMany.mockResolvedValue([labs]);
    const { groups } = await service.listJobOpenings(JobsListQueryParams.parse({}), viewer);
    expect(groups[0].team).toMatchObject({ jobReferEmail: expected, inAppApplyAvailable: true });
    const detail = await service.getJobOpening('a-job', viewer);
    expect(detail.team).toMatchObject({ jobReferEmail: expected, inAppApplyAvailable: true });
  });

  it('applies the same team type and pay where to the counts, the paging and the roles', async () => {
    await service.listJobOpenings(
      JobsListQueryParams.parse({ teamType: 'network', payMin: '180000', payCurrency: 'USD', payPeriod: 'year' })
    );

    const wheres = [
      jobOpeningCount.mock.calls[0][0].where,
      jobOpeningGroupBy.mock.calls[0][0].where,
      jobOpeningFindMany.mock.calls[0][0].where,
      teamFindMany.mock.calls[0][0].select.jobOpenings.where,
    ];
    for (const where of wheres) {
      expect(where.AND).toContainEqual(buildTeamTypeWhere('network'));
      expect(where.AND).toContainEqual({
        payMin: { not: null },
        payMax: { gte: 180000 },
        payCurrency: 'USD',
        payPeriod: 'year',
      });
    }
  });

  it('requires teamType on the list group only, so /for-you keeps the shared group schema', () => {
    const sharedTeam = {
      uid: 'a',
      name: 'a',
      logoUrl: null,
      focusAreas: [],
      subFocusAreas: [],
      jobReferEmail: null,
      inAppApplyAvailable: true,
      interestedInTeamCount: 0,
      viewerIsInterestedInTeam: false,
    };
    expect(JobTeamGroupSchema.safeParse({ team: sharedTeam, totalRoles: 0, roles: [] }).success).toBe(true);
    expect(JobsListTeamGroupSchema.safeParse({ team: sharedTeam, totalRoles: 0, roles: [] }).success).toBe(false);
    expect(
      JobsListTeamGroupSchema.safeParse({
        team: { ...sharedTeam, teamType: 'portfolio', boardGroup: null },
        totalRoles: 0,
        roles: [],
      }).success
    ).toBe(true);
  });
});
