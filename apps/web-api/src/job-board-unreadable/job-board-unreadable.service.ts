import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { DISCONTINUED_INDUSTRY_TAG, PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import { HIDDEN_JOB_OPENING_STATUSES } from '../job-openings/job-openings-query.service';
import { ListUnreadableBoardsQuery } from './dto/job-board-unreadable.dto';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The crawler prefixes failure details with an internal retry marker, e.g. "[strike 2/2] ". */
const stripStrikeMarker = (details: string | null) => details?.replace(/^\[strike \d+\/\d+\]\s*/, '') ?? null;

/**
 * Portfolio teams whose job board was read successfully before but not in the last `days` days
 * (LAB-3414). Teams that never had a successful read are not listed: they have no board to fix.
 */
@Injectable()
export class JobBoardUnreadableService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListUnreadableBoardsQuery, now: Date = new Date()) {
    const cutoff = new Date(now.getTime() - query.days * MS_PER_DAY);
    const where: Prisma.TeamJobEnrichmentWhereInput = {
      lastSuccessfulRefreshAt: { lt: cutoff },
      team: {
        communityAffiliations: { some: { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION } },
        industryTags: { none: { title: DISCONTINUED_INDUSTRY_TAG } },
      },
    };

    const [rows, total] = await Promise.all([
      this.prisma.teamJobEnrichment.findMany({
        where,
        orderBy: { lastSuccessfulRefreshAt: 'asc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          teamUid: true,
          careersPageUrl: true,
          lastSuccessfulRefreshAt: true,
          lastEnrichmentDate: true,
          dataDiscrepancyFlag: true,
          discrepancyDetails: true,
          team: { select: { uid: true, name: true, logo: { select: { url: true } } } },
        },
      }),
      this.prisma.teamJobEnrichment.count({ where }),
    ]);

    const teamUids = rows.map((row) => row.teamUid);
    const oldest = rows.reduce<Date | null>(
      (min, row) =>
        row.lastSuccessfulRefreshAt && (!min || row.lastSuccessfulRefreshAt < min) ? row.lastSuccessfulRefreshAt : min,
      null
    );

    const [openGroups, closed] = teamUids.length
      ? await Promise.all([
          this.prisma.jobOpening.groupBy({
            by: ['teamUid'],
            where: { teamUid: { in: teamUids }, status: { notIn: HIDDEN_JOB_OPENING_STATUSES }, inactiveAt: null },
            _count: { _all: true },
          }),
          this.prisma.jobOpening.findMany({
            where: { teamUid: { in: teamUids }, closedAt: { gte: oldest ?? cutoff } },
            select: { teamUid: true, closedAt: true },
          }),
        ])
      : [[], []];

    const openByTeam = new Map(openGroups.map((group) => [group.teamUid, group._count._all]));

    return {
      days: query.days,
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: rows.map((row) => ({
        team: { uid: row.team.uid, name: row.team.name, logoUrl: row.team.logo?.url ?? null },
        careersPageUrl: row.careersPageUrl ?? null,
        lastSuccessfulRefreshAt: row.lastSuccessfulRefreshAt?.toISOString() ?? null,
        lastEnrichmentDate: row.lastEnrichmentDate?.toISOString() ?? null,
        dataDiscrepancyFlag: row.dataDiscrepancyFlag ?? null,
        discrepancyDetails: stripStrikeMarker(row.discrepancyDetails),
        openRoles: openByTeam.get(row.teamUid) ?? 0,
        closedSinceLastRead: closed.filter(
          (job) =>
            job.teamUid === row.teamUid &&
            job.closedAt &&
            row.lastSuccessfulRefreshAt &&
            job.closedAt >= row.lastSuccessfulRefreshAt
        ).length,
      })),
    };
  }
}
