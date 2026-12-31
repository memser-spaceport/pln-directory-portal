import { Injectable, Logger } from '@nestjs/common';
import { Prisma, TeamFundingEnrichmentOutcome, TeamStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../teams/team-public-visibility';
import { TeamFundingAiService } from './team-funding-ai.service';
import { fetchPublicPage, findPortfolioUrl, FetchedPage } from './team-funding-fetch';
import { TEAM_FUNDING_RERUN_AFTER_DAYS } from './team-funding.constants';
import {
  acceptExtractedInvestment,
  acceptExtractedRound,
  crunchbaseOrgUrl,
  dealroomCompanyUrl,
  keepFundingNewsCandidate,
  slugifyTeamName,
} from './team-funding-verification';

@Injectable()
export class TeamFundingEnrichmentService {
  private readonly logger = new Logger(TeamFundingEnrichmentService.name);

  constructor(private readonly prisma: PrismaService, private readonly ai: TeamFundingAiService) {}

  async findDueTeams() {
    const staleBefore = new Date(Date.now() - TEAM_FUNDING_RERUN_AFTER_DAYS * 24 * 60 * 60 * 1000);
    return this.prisma.team.findMany({
      where: {
        status: TeamStatus.ACTIVE,
        AND: [
          PUBLICLY_VISIBLE_TEAM_WHERE,
          {
            OR: [
              { fundingEnrichment: null },
              { fundingEnrichment: { lastRunAt: { lt: staleBefore } } },
              { fundingEnrichment: { lastRunAt: null } },
            ],
          },
        ],
      },
      select: {
        uid: true,
        name: true,
        website: true,
        blog: true,
        isFund: true,
        crunchbaseHandler: true,
      },
      orderBy: { updatedAt: 'asc' },
    });
  }

  async run(options: { teamUid?: string } = {}): Promise<{ processed: number; failed: number }> {
    const teams = options.teamUid
      ? await this.prisma.team.findMany({
          where: { uid: options.teamUid },
          select: {
            uid: true,
            name: true,
            website: true,
            blog: true,
            isFund: true,
            crunchbaseHandler: true,
          },
        })
      : await this.findDueTeams();

    let processed = 0;
    let failed = 0;
    for (const team of teams) {
      try {
        await this.enrichTeam(team);
        processed++;
      } catch (error) {
        failed++;
        this.logger.error(
          `Team funding enrichment failed for ${team.uid}: ${error instanceof Error ? error.message : error}`
        );
      }
    }
    return { processed, failed };
  }

  async enrichTeam(team: {
    uid: string;
    name: string;
    website: string | null;
    blog: string | null;
    isFund: boolean;
    crunchbaseHandler: string | null;
  }): Promise<void> {
    const pages: FetchedPage[] = [];
    const newsItems = await this.prisma.teamNewsItem.findMany({
      where: { teamUid: team.uid, eventType: 'FUNDING' },
      select: { uid: true, eventType: true, title: true, summary: true, sourceUrl: true },
      orderBy: { eventDate: 'desc' },
      take: 20,
    });

    for (const item of newsItems) {
      if (!keepFundingNewsCandidate(item)) {
        continue;
      }
      pages.push({
        url: item.sourceUrl,
        sourceName: 'Team news',
        text: `${item.title}. ${item.summary ?? ''}`.trim(),
        html: '',
      });
    }

    if (team.website) {
      const site = await fetchPublicPage(team.website, 'Team website');
      if (site) {
        pages.push(site);
        if (team.isFund) {
          const portfolioUrl =
            findPortfolioUrl(team.website, site.html) ?? new URL('/portfolio', team.website).toString();
          if (portfolioUrl !== team.website) {
            const portfolio = await fetchPublicPage(portfolioUrl, 'Fund portfolio');
            if (portfolio) {
              pages.push(portfolio);
            }
          }
        }
      }
    }

    if (team.blog && team.blog !== team.website) {
      const blog = await fetchPublicPage(team.blog, 'Team blog');
      if (blog) {
        pages.push(blog);
      }
    }

    if (team.crunchbaseHandler) {
      const crunchbase = await fetchPublicPage(crunchbaseOrgUrl(team.crunchbaseHandler), 'Crunchbase');
      if (crunchbase) {
        pages.push(crunchbase);
      }
    }

    const slug = slugifyTeamName(team.name);
    if (slug) {
      const dealroom = await fetchPublicPage(dealroomCompanyUrl(slug), 'Dealroom');
      if (dealroom && dealroom.text.toLowerCase().includes(team.name.toLowerCase())) {
        pages.push(dealroom);
      }
    }

    if (pages.length === 0) {
      await this.writeOutcome(team.uid, 'NO_SOURCES', null);
      return;
    }

    const pageText = pages.map((page) => page.text).join('\n');
    let extracted;
    try {
      extracted = await this.ai.extract({ teamName: team.name, isFund: team.isFund, pages });
    } catch (error) {
      await this.writeOutcome(team.uid, 'EXTRACT_FAILED', error instanceof Error ? error.message : 'extract failed');
      return;
    }

    const now = new Date();
    const allowedUrls = new Set(pages.map((page) => page.url));

    for (const round of extracted.rounds) {
      if (!allowedUrls.has(round.sourceUrl) || !acceptExtractedRound(round, team.name, pageText)) {
        continue;
      }
      const announcedAt = parseDate(round.announcedAt);
      const newsItemUid = newsItems.find((item) => item.sourceUrl === round.sourceUrl)?.uid ?? null;
      await this.upsertRound({
        teamUid: team.uid,
        status: round.status,
        stage: emptyToNull(round.stage),
        announcedAt,
        amountUsd: round.amountUsd,
        sourceUrl: round.sourceUrl,
        sourceName: round.sourceName || sourceNameFromUrl(round.sourceUrl),
        newsItemUid,
        investorNames: round.investorNames.filter((name) => name.trim().length > 0),
        lastCheckedAt: now,
      });
    }

    if (team.isFund) {
      for (const investment of extracted.investments) {
        if (!allowedUrls.has(investment.sourceUrl) || !acceptExtractedInvestment(investment)) {
          continue;
        }
        const backedTeamUid = await this.matchDirectoryTeam(investment.backedTeamName);
        await this.upsertInvestment({
          fundTeamUid: team.uid,
          backedTeamUid,
          backedTeamName: investment.backedTeamName.trim(),
          announcedAt: parseDate(investment.announcedAt),
          amountUsd: investment.amountUsd,
          sourceUrl: investment.sourceUrl,
          sourceName: investment.sourceName || sourceNameFromUrl(investment.sourceUrl),
          lastCheckedAt: now,
        });
      }
    }

    await this.matchInvestorsToFunds(team.uid);
    await this.writeOutcome(team.uid, 'OK', null);
  }

  private async upsertRound(data: {
    teamUid: string;
    status: 'OPEN' | 'CLOSED';
    stage: string | null;
    announcedAt: Date | null;
    amountUsd: number | null;
    sourceUrl: string;
    sourceName: string;
    newsItemUid: string | null;
    investorNames: string[];
    lastCheckedAt: Date;
  }) {
    const existing = await this.prisma.teamFundingRound.findFirst({
      where: {
        teamUid: data.teamUid,
        sourceUrl: data.sourceUrl,
        status: data.status,
        announcedAt: data.announcedAt,
      },
    });
    const payload = {
      stage: data.stage,
      amountUsd: data.amountUsd === null ? null : new Prisma.Decimal(data.amountUsd),
      sourceName: data.sourceName,
      newsItemUid: data.newsItemUid,
      investorNames: data.investorNames,
      lastCheckedAt: data.lastCheckedAt,
    };
    if (existing) {
      await this.prisma.teamFundingRound.update({ where: { uid: existing.uid }, data: payload });
      return existing.uid;
    }
    const created = await this.prisma.teamFundingRound.create({
      data: {
        teamUid: data.teamUid,
        status: data.status,
        announcedAt: data.announcedAt,
        sourceUrl: data.sourceUrl,
        ...payload,
      },
    });
    return created.uid;
  }

  private async upsertInvestment(data: {
    fundTeamUid: string;
    backedTeamUid: string | null;
    backedTeamName: string;
    announcedAt: Date | null;
    amountUsd: number | null;
    sourceUrl: string;
    sourceName: string;
    lastCheckedAt: Date;
  }) {
    await this.prisma.fundInvestment.upsert({
      where: {
        fundTeamUid_sourceUrl_backedTeamName: {
          fundTeamUid: data.fundTeamUid,
          sourceUrl: data.sourceUrl,
          backedTeamName: data.backedTeamName,
        },
      },
      create: {
        ...data,
        amountUsd: data.amountUsd === null ? null : new Prisma.Decimal(data.amountUsd),
      },
      update: {
        backedTeamUid: data.backedTeamUid,
        announcedAt: data.announcedAt,
        amountUsd: data.amountUsd === null ? null : new Prisma.Decimal(data.amountUsd),
        sourceName: data.sourceName,
        lastCheckedAt: data.lastCheckedAt,
      },
    });
  }

  private async matchDirectoryTeam(name: string): Promise<string | null> {
    const matches = await this.prisma.team.findMany({
      where: { name: { equals: name.trim(), mode: 'insensitive' } },
      select: { uid: true },
      take: 2,
    });
    return matches.length === 1 ? matches[0].uid : null;
  }

  private async matchInvestorsToFunds(teamUid: string) {
    const rounds = await this.prisma.teamFundingRound.findMany({
      where: { teamUid },
      select: { uid: true, investorNames: true, announcedAt: true, amountUsd: true, sourceUrl: true, sourceName: true },
    });
    for (const round of rounds) {
      for (const investorName of round.investorNames) {
        const funds = await this.prisma.team.findMany({
          where: { isFund: true, name: { equals: investorName.trim(), mode: 'insensitive' } },
          select: { uid: true, name: true },
          take: 2,
        });
        if (funds.length !== 1) {
          continue;
        }
        const backed = await this.prisma.team.findUnique({ where: { uid: teamUid }, select: { name: true } });
        if (!backed) {
          continue;
        }
        await this.prisma.fundInvestment.upsert({
          where: {
            fundTeamUid_sourceUrl_backedTeamName: {
              fundTeamUid: funds[0].uid,
              sourceUrl: round.sourceUrl,
              backedTeamName: backed.name,
            },
          },
          create: {
            fundTeamUid: funds[0].uid,
            backedTeamUid: teamUid,
            backedTeamName: backed.name,
            roundUid: round.uid,
            announcedAt: round.announcedAt,
            amountUsd: round.amountUsd,
            sourceUrl: round.sourceUrl,
            sourceName: round.sourceName,
            lastCheckedAt: new Date(),
          },
          update: {
            backedTeamUid: teamUid,
            roundUid: round.uid,
            announcedAt: round.announcedAt,
            amountUsd: round.amountUsd,
            lastCheckedAt: new Date(),
          },
        });
      }
    }
  }

  private async writeOutcome(teamUid: string, lastOutcome: TeamFundingEnrichmentOutcome, lastError: string | null) {
    await this.prisma.teamFundingEnrichment.upsert({
      where: { teamUid },
      create: { teamUid, lastRunAt: new Date(), lastOutcome, lastError },
      update: { lastRunAt: new Date(), lastOutcome, lastError },
    });
  }
}

function parseDate(value: string | null): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function emptyToNull(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function sourceNameFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Public source';
  }
}
