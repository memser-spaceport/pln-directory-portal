import { NotFoundException } from '@nestjs/common';
import { JobOpeningStatus } from '@prisma/client';
import type { PrismaService } from '../shared/prisma.service';
import { JobOpeningsEnrichmentService } from './job-openings-enrichment.service';

type PrismaMock = {
  team: { findUnique: jest.Mock; findMany: jest.Mock; count: jest.Mock };
  jobOpening: { findMany: jest.Mock };
  teamJobEnrichment: { findUnique: jest.Mock; update: jest.Mock; create: jest.Mock };
};

const buildPrismaMock = (): PrismaMock => ({
  team: { findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  jobOpening: { findMany: jest.fn() },
  teamJobEnrichment: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
});

describe('JobOpeningsEnrichmentService', () => {
  let service: JobOpeningsEnrichmentService;
  let prisma: PrismaMock;

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new JobOpeningsEnrichmentService(prisma as unknown as PrismaService);
  });

  describe('getTeamsWithEnrichment', () => {
    it('stamps isPresentInPlPortfolio and isDiscontinued from team relations', async () => {
      prisma.team.findMany.mockResolvedValue([
        {
          uid: 'team-a',
          name: 'Portco Active',
          priority: 2,
          website: null,
          linkedinHandler: null,
          communityAffiliations: [{ title: 'PL Portfolio' }],
          industryTags: [],
          teamFocusAreas: [],
          jobEnrichment: null,
        },
        {
          uid: 'team-b',
          name: 'Discontinued Co',
          priority: 3,
          website: null,
          linkedinHandler: null,
          communityAffiliations: [],
          industryTags: [{ title: 'Discontinued' }],
          teamFocusAreas: [],
          jobEnrichment: null,
        },
        {
          uid: 'team-c',
          name: 'Plain Team',
          priority: 99,
          website: null,
          linkedinHandler: null,
          communityAffiliations: [],
          industryTags: [{ title: 'AI' }],
          teamFocusAreas: [],
          jobEnrichment: null,
        },
      ]);
      prisma.team.count.mockResolvedValue(3);

      const out = await service.getTeamsWithEnrichment(1, 100);

      expect(out.teams).toHaveLength(3);
      expect(out.teams[0]).toMatchObject({
        uid: 'team-a',
        priority: 2,
        isPresentInPlPortfolio: true,
        isDiscontinued: false,
      });
      expect(out.teams[1]).toMatchObject({
        uid: 'team-b',
        isPresentInPlPortfolio: false,
        isDiscontinued: true,
      });
      expect(out.teams[2]).toMatchObject({
        uid: 'team-c',
        priority: null,
        isPresentInPlPortfolio: false,
        isDiscontinued: false,
      });
    });
  });

  describe('getTeamsWithEnrichment: priority filter (LAB-3553)', () => {
    beforeEach(() => {
      prisma.team.findMany.mockResolvedValue([]);
      prisma.team.count.mockResolvedValue(0);
    });

    it('returns teams of every priority, including unset, when no filter is given', async () => {
      await service.getTeamsWithEnrichment(1, 100);
      expect(prisma.team.findMany.mock.calls[0][0].where).toEqual({});
      expect(prisma.team.count).toHaveBeenCalledWith({ where: {} });
    });

    it('keeps an explicit priority filter', async () => {
      await service.getTeamsWithEnrichment(1, 100, [4, 5]);
      expect(prisma.team.findMany.mock.calls[0][0].where).toEqual({ priority: { in: [4, 5] } });
    });
  });

  describe('getJobOpeningsByTeam', () => {
    const teamUid = 'clwsaznzq005gut02irrhntzc';
    const detectionDate = new Date('2026-05-03T00:19:50.371Z');
    const updatedAt = new Date('2026-05-03T00:19:56.505Z');
    const lastSeenLive = new Date('2026-06-01T12:00:00.000Z');

    it('returns reconciliation fields required by the enrichment client', async () => {
      prisma.team.findUnique.mockResolvedValue({ uid: teamUid, name: 'Airship' });
      prisma.jobOpening.findMany.mockResolvedValue([
        {
          uid: 'job-uid-1',
          canonicalKey: 'airship||strategy coordinator||remote - u.s.',
          dedupKey: 'https://job-boards.eu.greenhouse.io/airship/jobs/4673656101',
          teamUid,
          roleTitle: 'Strategy Coordinator',
          roleCategory: 'Leadership/Exec',
          seniority: 'Principal+ (L6-L7)',
          location: ['US'],
          workMode: 'remote',
          sourceLink: 'https://job-boards.eu.greenhouse.io/airship/jobs/4673656101',
          postedDate: new Date('2025-09-16T17:04:06.000Z'),
          lastSeenLive,
          status: JobOpeningStatus.NEW,
          managedBy: 'INTEGRATION',
          integrationKeyUid: 'ik-1',
          publishedAt: new Date('2026-05-03T00:19:50.371Z'),
          summary: 'Coordinate strategy across teams',
          descriptionHtml: '<p>Full posting body</p>',
          detectionDate,
          updatedAt,
        },
      ]);

      const out = await service.getJobOpeningsByTeam(teamUid);

      expect(out.teamUid).toBe(teamUid);
      expect(out.teamName).toBe('Airship');
      expect(out.jobOpenings).toHaveLength(1);
      expect(out.jobOpenings[0]).toMatchObject({
        uid: 'job-uid-1',
        canonicalKey: 'airship||strategy coordinator||remote - u.s.',
        dedupKey: 'https://job-boards.eu.greenhouse.io/airship/jobs/4673656101',
        teamUid,
        roleTitle: 'Strategy Coordinator',
        lastSeenLive: lastSeenLive.toISOString(),
        status: JobOpeningStatus.NEW,
        managedBy: 'INTEGRATION',
        integrationKeyUid: 'ik-1',
        publishedAt: '2026-05-03T00:19:50.371Z',
        summary: 'Coordinate strategy across teams',
        descriptionHtml: '<p>Full posting body</p>',
      });
    });

    it('returns null managedBy and publishedAt for legacy rows without them', async () => {
      prisma.team.findUnique.mockResolvedValue({ uid: teamUid, name: 'Airship' });
      prisma.jobOpening.findMany.mockResolvedValue([
        {
          uid: 'job-uid-2',
          canonicalKey: 'airship||engineer||remote',
          dedupKey: 'https://job-boards.eu.greenhouse.io/airship/jobs/1',
          teamUid,
          roleTitle: 'Engineer',
          location: [],
          status: JobOpeningStatus.STALE,
          managedBy: null,
          publishedAt: null,
          detectionDate,
          updatedAt,
        },
      ]);

      const out = await service.getJobOpeningsByTeam(teamUid);

      expect(out.jobOpenings[0]).toMatchObject({ managedBy: null, integrationKeyUid: null, publishedAt: null });
    });

    it('throws when team is not found', async () => {
      prisma.team.findUnique.mockResolvedValue(null);
      await expect(service.getJobOpeningsByTeam(teamUid)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('batchUpdateEnrichment: lastSuccessfulRefreshAt (LAB-3414)', () => {
    const item = {
      teamUid: 'team-a',
      careersPageUrl: 'https://jobs.ashbyhq.com/acme',
      openRolesCount: 3,
      lastEnrichmentDate: '2026-12-07T10:00:00.000Z',
    };

    it('stores the success time when the item carries it', async () => {
      prisma.teamJobEnrichment.findUnique.mockResolvedValue({ id: 1 });

      await service.batchUpdateEnrichment([{ ...item, lastSuccessfulRefreshAt: '2026-12-07T10:00:00.000Z' }]);

      expect(prisma.teamJobEnrichment.update.mock.calls[0][0].data.lastSuccessfulRefreshAt).toEqual(
        new Date('2026-12-07T10:00:00.000Z')
      );
    });

    it('keeps the stored success time when a failed run leaves it out', async () => {
      prisma.teamJobEnrichment.findUnique.mockResolvedValue({ id: 1 });

      await service.batchUpdateEnrichment([{ ...item, openRolesCount: 0, dataDiscrepancyFlag: 'DEAD_URL' }]);

      expect(prisma.teamJobEnrichment.update.mock.calls[0][0].data).not.toHaveProperty('lastSuccessfulRefreshAt');
    });

    it('creates a row without a success time after a failed first run', async () => {
      prisma.teamJobEnrichment.findUnique.mockResolvedValue(null);

      await service.batchUpdateEnrichment([{ teamUid: 'team-a', dataDiscrepancyFlag: 'DEAD_URL' }]);

      expect(prisma.teamJobEnrichment.create.mock.calls[0][0].data).not.toHaveProperty('lastSuccessfulRefreshAt');
    });

    it('returns the success time with the team enrichment', async () => {
      prisma.team.findMany.mockResolvedValue([
        {
          uid: 'team-a',
          name: 'Acme',
          priority: 1,
          website: null,
          linkedinHandler: null,
          communityAffiliations: [],
          industryTags: [],
          teamFocusAreas: [],
          jobEnrichment: {
            uid: 'e1',
            teamUid: 'team-a',
            careersPageUrl: 'https://jobs.ashbyhq.com/acme',
            openRolesCount: 3,
            lastEnrichmentDate: new Date('2026-12-07T10:00:00.000Z'),
            lastSuccessfulRefreshAt: new Date('2026-12-01T10:00:00.000Z'),
            enrichmentSource: 'Ashby Posting API',
            dataDiscrepancyFlag: null,
            discrepancyDetails: null,
            needsReview: false,
            createdAt: new Date('2026-05-01T00:00:00.000Z'),
            updatedAt: new Date('2026-12-07T10:00:00.000Z'),
          },
        },
      ]);
      prisma.team.count.mockResolvedValue(1);

      const out = await service.getTeamsWithEnrichment(1, 100);

      expect(out.teams[0].enrichment?.lastSuccessfulRefreshAt).toBe('2026-12-01T10:00:00.000Z');
    });
  });
});
