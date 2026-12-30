import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import { TeamsService } from '../teams/teams.service';
import {
  TeamFundingResponse,
  TeamInvestmentsQuery,
  TeamInvestmentsResponse,
} from 'libs/contracts/src/schema/team-funding';
import { decimalToNumber, deriveFundingFlags, toIso } from './team-funding-derivation';

@Injectable()
export class TeamFundingQueryService {
  constructor(private readonly prisma: PrismaService, private readonly teamsService: TeamsService) {}

  async getTeamFunding(uid: string, userEmail?: string, now = new Date()): Promise<TeamFundingResponse> {
    await this.teamsService.assertTeamVisibleToViewer(uid, userEmail);
    const rounds = await this.prisma.teamFundingRound.findMany({
      where: { teamUid: uid },
      orderBy: [{ announcedAt: 'desc' }, { createdAt: 'desc' }],
    });
    const flags = deriveFundingFlags(rounds, now);
    return {
      isOpen: flags.isOpen,
      isRecent: flags.isRecent,
      rounds: rounds.map((round) => ({
        uid: round.uid,
        status: round.status,
        stage: round.stage,
        announcedAt: toIso(round.announcedAt),
        amountUsd: decimalToNumber(round.amountUsd),
        sourceUrl: round.sourceUrl,
        sourceName: round.sourceName,
        newsItemUid: round.newsItemUid,
        investorNames: round.investorNames,
        lastCheckedAt: round.lastCheckedAt.toISOString(),
      })),
    };
  }

  async getTeamInvestments(
    uid: string,
    query: TeamInvestmentsQuery,
    userEmail?: string
  ): Promise<TeamInvestmentsResponse> {
    const team = await this.teamsService.assertTeamVisibleToViewer(uid, userEmail);
    const fund = await this.prisma.team.findUnique({
      where: { uid: team.uid },
      select: { isFund: true },
    });
    if (!fund?.isFund) {
      throw new BadRequestException('Investments are available for fund teams only');
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = { fundTeamUid: uid };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.fundInvestment.count({ where }),
      this.prisma.fundInvestment.findMany({
        where,
        orderBy: [{ announcedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      page,
      limit,
      total,
      items: rows.map((row) => ({
        uid: row.uid,
        backedTeamUid: row.backedTeamUid,
        backedTeamName: row.backedTeamName,
        roundUid: row.roundUid,
        announcedAt: toIso(row.announcedAt),
        amountUsd: decimalToNumber(row.amountUsd),
        sourceUrl: row.sourceUrl,
        sourceName: row.sourceName,
        lastCheckedAt: row.lastCheckedAt.toISOString(),
      })),
    };
  }
}
