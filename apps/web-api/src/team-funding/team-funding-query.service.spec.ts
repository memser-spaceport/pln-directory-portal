jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class {} }));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { TeamFundingQueryService } from './team-funding-query.service';

describe('TeamFundingQueryService', () => {
  const prisma = {
    teamFundingRound: { findMany: jest.fn() },
    team: { findUnique: jest.fn() },
    fundInvestment: { count: jest.fn(), findMany: jest.fn() },
    $transaction: jest.fn(),
  };
  const teamsService = { assertTeamVisibleToViewer: jest.fn() };
  const service = new TeamFundingQueryService(prisma as any, teamsService as any);

  beforeEach(() => {
    jest.clearAllMocks();
    teamsService.assertTeamVisibleToViewer.mockResolvedValue({ uid: 'team-1', name: 'Acme' });
  });

  it('uses the team page visibility rule for funding reads', async () => {
    teamsService.assertTeamVisibleToViewer.mockRejectedValue(new ForbiddenException('Team is inactive'));
    await expect(service.getTeamFunding('hidden', undefined)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.teamFundingRound.findMany).not.toHaveBeenCalled();
  });

  it('returns derived open and recent flags', async () => {
    prisma.teamFundingRound.findMany.mockResolvedValue([
      {
        uid: 'r1',
        status: 'OPEN',
        stage: null,
        announcedAt: null,
        amountUsd: null,
        sourceUrl: 'https://example.com/raising',
        sourceName: 'Example',
        newsItemUid: null,
        investorNames: [],
        lastCheckedAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    ]);
    const result = await service.getTeamFunding('team-1', undefined, new Date('2026-12-29T00:00:00.000Z'));
    expect(result.isOpen).toBe(true);
    expect(result.isRecent).toBe(false);
    expect(result.rounds).toHaveLength(1);
  });

  it('refuses investments for a team that is not a fund', async () => {
    prisma.team.findUnique.mockResolvedValue({ isFund: false });
    await expect(service.getTeamInvestments('team-1', { page: 1, limit: 20 })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('paginates investments for a fund', async () => {
    prisma.team.findUnique.mockResolvedValue({ isFund: true });
    prisma.$transaction.mockResolvedValue([
      1,
      [
        {
          uid: 'inv-1',
          backedTeamUid: 'backed-1',
          backedTeamName: 'Acme',
          roundUid: null,
          announcedAt: new Date('2026-11-01T00:00:00.000Z'),
          amountUsd: null,
          sourceUrl: 'https://fund.example/portfolio',
          sourceName: 'Fund portfolio',
          lastCheckedAt: new Date('2026-12-01T00:00:00.000Z'),
        },
      ],
    ]);
    const result = await service.getTeamInvestments('fund-1', { page: 1, limit: 20 });
    expect(result).toMatchObject({ page: 1, limit: 20, total: 1 });
    expect(result.items[0].backedTeamName).toBe('Acme');
  });
});
