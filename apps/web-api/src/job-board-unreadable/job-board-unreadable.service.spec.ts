import type { PrismaService } from '../shared/prisma.service';
import { JobBoardUnreadableService } from './job-board-unreadable.service';

const NOW = new Date('2026-12-07T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

describe('JobBoardUnreadableService', () => {
  const prisma = {
    teamJobEnrichment: { findMany: jest.fn(), count: jest.fn() },
    jobOpening: { groupBy: jest.fn(), findMany: jest.fn() },
  };
  const service = new JobBoardUnreadableService(prisma as unknown as PrismaService);
  const query = { days: 28, page: 1, pageSize: 50 };

  beforeEach(() => jest.resetAllMocks());

  it('asks for portfolio, non-discontinued teams whose last successful read is older than the window', async () => {
    prisma.teamJobEnrichment.findMany.mockResolvedValue([]);
    prisma.teamJobEnrichment.count.mockResolvedValue(0);

    const out = await service.list(query, NOW);

    const where = prisma.teamJobEnrichment.findMany.mock.calls[0][0].where;
    expect(where.lastSuccessfulRefreshAt).toEqual({ lt: daysAgo(28) });
    expect(where.team).toEqual({
      communityAffiliations: { some: { title: 'PL Portfolio' } },
      industryTags: { none: { title: 'Discontinued' } },
    });
    expect(prisma.teamJobEnrichment.count).toHaveBeenCalledWith({ where });
    expect(prisma.jobOpening.groupBy).not.toHaveBeenCalled();
    expect(out).toEqual({ days: 28, page: 1, pageSize: 50, total: 0, items: [] });
  });

  it('a team read 27 days ago is inside the window and one read 28 days ago is outside it', async () => {
    prisma.teamJobEnrichment.findMany.mockResolvedValue([]);
    prisma.teamJobEnrichment.count.mockResolvedValue(0);
    await service.list(query, NOW);
    const { lt } = prisma.teamJobEnrichment.findMany.mock.calls[0][0].where.lastSuccessfulRefreshAt;
    expect(daysAgo(27) < lt).toBe(false);
    expect(new Date(daysAgo(28).getTime() - 1) < lt).toBe(true);
  });

  it('returns the board, the last reads, open roles and roles closed since the last successful read', async () => {
    prisma.teamJobEnrichment.findMany.mockResolvedValue([
      {
        teamUid: 't1',
        careersPageUrl: 'https://jobs.ashbyhq.com/acme',
        lastSuccessfulRefreshAt: daysAgo(40),
        lastEnrichmentDate: daysAgo(1),
        dataDiscrepancyFlag: 'DEAD_URL',
        discrepancyDetails: '[strike 2/2] No careers page URL found, or extraction returned null.',
        team: { uid: 't1', name: 'Acme', logo: { url: 'https://logo/acme.png' } },
      },
    ]);
    prisma.teamJobEnrichment.count.mockResolvedValue(1);
    prisma.jobOpening.groupBy.mockResolvedValue([{ teamUid: 't1', _count: { _all: 2 } }]);
    prisma.jobOpening.findMany.mockResolvedValue([
      { teamUid: 't1', closedAt: daysAgo(10) },
      { teamUid: 't1', closedAt: daysAgo(12) },
      { teamUid: 't1', closedAt: daysAgo(45) },
    ]);

    const out = await service.list(query, NOW);

    expect(out.items).toEqual([
      {
        team: { uid: 't1', name: 'Acme', logoUrl: 'https://logo/acme.png' },
        careersPageUrl: 'https://jobs.ashbyhq.com/acme',
        lastSuccessfulRefreshAt: daysAgo(40).toISOString(),
        lastEnrichmentDate: daysAgo(1).toISOString(),
        dataDiscrepancyFlag: 'DEAD_URL',
        discrepancyDetails: 'No careers page URL found, or extraction returned null.',
        openRoles: 2,
        closedSinceLastRead: 2,
      },
    ]);
    expect(prisma.jobOpening.findMany.mock.calls[0][0].where).toEqual({
      teamUid: { in: ['t1'] },
      closedAt: { gte: daysAgo(40) },
    });
  });
});
