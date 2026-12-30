jest.mock('./team-funding-fetch', () => ({
  fetchPublicPage: jest.fn(),
  findPortfolioUrl: jest.fn(),
}));
jest.mock('./team-funding-ai.service', () => ({ TeamFundingAiService: class {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));

import { fetchPublicPage } from './team-funding-fetch';
import { TeamFundingEnrichmentService } from './team-funding-enrichment.service';

describe('TeamFundingEnrichmentService', () => {
  const prisma = {
    teamNewsItem: { findMany: jest.fn() },
    teamFundingRound: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
    fundInvestment: { upsert: jest.fn() },
    team: { findMany: jest.fn(), findUnique: jest.fn() },
    teamFundingEnrichment: { upsert: jest.fn() },
  };
  const ai = { extract: jest.fn() };
  const service = new TeamFundingEnrichmentService(prisma as any, ai as any);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.teamNewsItem.findMany.mockResolvedValue([]);
    prisma.teamFundingRound.findMany.mockResolvedValue([]);
    prisma.teamFundingEnrichment.upsert.mockResolvedValue({});
    (fetchPublicPage as jest.Mock).mockResolvedValue(null);
  });

  it('upserts a verified closed round from a public source', async () => {
    prisma.teamNewsItem.findMany.mockResolvedValue([
      {
        uid: 'news-1',
        eventType: 'FUNDING',
        title: 'Acme raised a Series A',
        summary: 'The round closed',
        sourceUrl: 'https://example.com/acme-series-a',
      },
    ]);
    ai.extract.mockResolvedValue({
      rounds: [
        {
          status: 'CLOSED',
          stage: 'Series A',
          announcedAt: '2026-11-01',
          amountUsd: 5000000,
          sourceUrl: 'https://example.com/acme-series-a',
          sourceName: 'Example',
          investorNames: ['North Fund'],
        },
      ],
      investments: [],
    });
    prisma.teamFundingRound.findFirst.mockResolvedValue(null);
    prisma.teamFundingRound.create.mockResolvedValue({ uid: 'round-1' });
    prisma.team.findMany.mockResolvedValue([]);
    prisma.team.findUnique.mockResolvedValue({ name: 'Acme' });

    await service.enrichTeam({
      uid: 'team-1',
      name: 'Acme',
      website: null,
      blog: null,
      isFund: false,
      crunchbaseHandler: null,
    });

    expect(prisma.teamFundingRound.create).toHaveBeenCalled();
    expect(prisma.teamFundingEnrichment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ lastOutcome: 'OK' }),
      })
    );
  });

  it('does not store a round whose source is not in the fetched pages', async () => {
    prisma.teamNewsItem.findMany.mockResolvedValue([
      {
        uid: 'news-1',
        eventType: 'FUNDING',
        title: 'Acme raised a Series A',
        summary: 'The round closed',
        sourceUrl: 'https://example.com/acme-series-a',
      },
    ]);
    ai.extract.mockResolvedValue({
      rounds: [
        {
          status: 'CLOSED',
          stage: 'Series A',
          announcedAt: '2026-11-01',
          amountUsd: 1,
          sourceUrl: 'https://invented.example/round',
          sourceName: 'Invented',
          investorNames: [],
        },
      ],
      investments: [],
    });

    await service.enrichTeam({
      uid: 'team-1',
      name: 'Acme',
      website: null,
      blog: null,
      isFund: false,
      crunchbaseHandler: null,
    });

    expect(prisma.teamFundingRound.create).not.toHaveBeenCalled();
  });
});
