import { Prisma, TeamStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { LogService } from '../shared/log.service';
import { TeamSearchFilters, TeamSearchOptions } from './team-search-filters';
import { recentTeamWhere } from './team-recent-where';
import { teamTierWhere } from './team-tier-where';
import { teamPriorityWhere } from './team-priority-where';

/** The funding stages the Startups collection keeps, matching the teams filter titles. */
const STARTUP_FUNDING_STAGES = ['Pre-seed', 'Seed', 'Series A', 'Series B', 'Series C', 'Series D', 'Series E'];

const VENTURE_INVESTMENT_SOURCE = 'Venture Investment';

interface Input {
  prisma: Pick<PrismaService, '$queryRaw'>;
  logger: Pick<LogService, 'info'>;
  filters: TeamSearchFilters;
  options?: TeamSearchOptions;
}

/**
 * Teams a Members collection header counts.
 * Required lazily so this file does not statically import the members where graph into TeamsService.
 */
function memberCollectionTeamWhere(source: string | undefined): Prisma.TeamWhereInput | undefined {
  const { memberSetWhere } = require('../members/member-set-where');
  const { countedMemberTeamsWhere } = require('../members/collection-count-where');
  const memberWhere = memberSetWhere(source);
  return memberWhere ? countedMemberTeamsWhere(memberWhere) : undefined;
}

/**
 * The team set `GET /v1/teams-search` lists and `GET /v1/teams-search/stats` counts. Both must use this one where,
 * so the stats never count a team the list would not show.
 */
export async function teamSearchWhere(input: Input): Promise<Prisma.TeamWhereInput> {
  const { prisma, logger, filters, options } = input;
  const conditions = [
    memberCollectionTeamWhere(filters.memberCollection) ?? {
      accessLevel: { not: 'L0' },
      ...statusWhere(options?.statusFilter),
    },
    filters.isFund !== undefined ? { isFund: isTrue(filters.isFund) } : undefined,
    filters.plnFriend !== undefined ? { plnFriend: filters.plnFriend === 'true' } : undefined,
    nameWhere(filters.searchBy),
    titleInWhere('membershipSources', filters.membershipSources),
    titleInWhere('communityAffiliations', filters.communityAffiliations),
    focusAreasWhere(filters.focusAreas),
    titleInWhere('industryTags', filters.tags),
    startupOrFundingWhere(filters),
    typicalCheckSizeWhere(filters),
    tierOrPriorityWhere({ filters, logger }),
    await investmentFocusWhere(prisma, filters.investmentFocus),
    isTrue(filters.isRecent) ? recentTeamWhere() : undefined,
    options?.restrictToTeamUids !== undefined ? { uid: { in: options.restrictToTeamUids } } : undefined,
  ];
  return { AND: conditions.filter((condition): condition is Prisma.TeamWhereInput => Boolean(condition)) };
}

function isTrue(value: unknown) {
  return value === true || value === 'true';
}

function statusWhere(statusFilter: TeamSearchOptions['statusFilter'] = 'ACTIVE'): Prisma.TeamWhereInput {
  if (statusFilter === 'ALL') {
    return {};
  }
  if (statusFilter === 'INACTIVE') {
    return { status: TeamStatus.INACTIVE };
  }
  return { status: { not: TeamStatus.INACTIVE } };
}

function nameWhere(searchBy?: string): Prisma.TeamWhereInput | undefined {
  const searchTerm = searchBy?.trim();
  if (!searchTerm) {
    return undefined;
  }
  return { name: { contains: searchTerm, mode: 'insensitive' } };
}

// Multi-value params are `|`-separated titles, matched without case.
function titlesIn(values: string): Prisma.StringFilter {
  return { in: values.split('|'), mode: 'insensitive' };
}

function titleInWhere(
  relation: 'membershipSources' | 'communityAffiliations' | 'industryTags',
  values?: string
): Prisma.TeamWhereInput | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }
  return { [relation]: { some: { title: titlesIn(values) } } };
}

function focusAreasWhere(focusAreas?: string): Prisma.TeamWhereInput | undefined {
  if (!focusAreas || focusAreas.length === 0) {
    return undefined;
  }
  return { teamFocusAreas: { some: { ancestorArea: { title: titlesIn(focusAreas) } } } };
}

function fundingStageWhere(fundingStage?: string): Prisma.TeamWhereInput | undefined {
  if (!fundingStage || fundingStage.length === 0) {
    return undefined;
  }
  return { fundingStage: { title: titlesIn(fundingStage) } };
}

function ventureInvestmentWhere(): Prisma.TeamWhereInput {
  return {
    membershipSources: {
      some: { title: { equals: VENTURE_INVESTMENT_SOURCE, mode: 'insensitive' } },
    },
  };
}

/** Startups is the funding stages or Venture Investment. A rail funding-stage filter still narrows that set. */
function startupOrFundingWhere(filters: TeamSearchFilters): Prisma.TeamWhereInput | undefined {
  const stageWhere = fundingStageWhere(filters.fundingStage);
  if (!isTrue(filters.startups)) {
    return stageWhere;
  }
  const startupsWhere: Prisma.TeamWhereInput = {
    OR: [{ fundingStage: { title: titlesIn(STARTUP_FUNDING_STAGES.join('|')) } }, ventureInvestmentWhere()],
  };
  return stageWhere ? { AND: [startupsWhere, stageWhere] } : startupsWhere;
}

function typicalCheckSizeWhere(filters: TeamSearchFilters): Prisma.TeamWhereInput | undefined {
  const min = Number(filters.minTypicalCheckSize);
  const max = Number(filters.maxTypicalCheckSize);
  if (!(min > 0) && !(max > 0)) {
    return undefined;
  }
  return {
    investorProfile: {
      typicalCheckSize: { ...(min > 0 ? { gte: min } : {}), ...(max > 0 ? { lte: max } : {}) },
    },
  };
}

interface TierInput {
  filters: TeamSearchFilters;
  logger: Pick<LogService, 'info'>;
}

// Legacy `tiers` and `priorities` may both be sent; then a team matching either is kept.
function tierOrPriorityWhere(input: TierInput): Prisma.TeamWhereInput | undefined {
  const { filters, logger } = input;
  const tierWhere = teamTierWhere(toCsv(filters.tiers));
  const priorityWhere = teamPriorityWhere(toCsv(filters.priorities));
  const wheres = [tierWhere, priorityWhere].filter((where) => Object.keys(where).length > 0);
  if (Object.keys(tierWhere).length > 0) {
    logger.info('[Teams] Legacy filter `tiers` used in search endpoint.');
  }
  if (wheres.length === 0) {
    return undefined;
  }
  if (wheres.length === 1) {
    return wheres[0];
  }
  logger.info('[Teams] Both tiers and priorities filters provided. Applying OR-union.');
  return { OR: wheres };
}

function toCsv(value?: string | (number | string)[]) {
  return Array.isArray(value) ? value.join(',') : value;
}

// Query params arrive as a plain string when the key is given once.
function toArray<T>(value: T[] | T): T[] {
  return Array.isArray(value) ? value : [value];
}

// `%` and `_` in the value stay wildcards, as they were before the value became a parameter.
function containsPattern(value: string) {
  return `%${value}%`;
}

async function investmentFocusWhere(
  prisma: Pick<PrismaService, '$queryRaw'>,
  investmentFocus?: string[]
): Promise<Prisma.TeamWhereInput | undefined> {
  if (!investmentFocus || investmentFocus.length === 0) {
    return undefined;
  }
  const matches = toArray(investmentFocus).map(
    (focus) => Prisma.sql`EXISTS (
      SELECT 1 FROM unnest(ip."investmentFocus") AS focus_item
      WHERE LOWER(focus_item) LIKE LOWER(${containsPattern(focus)})
    )`
  );
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    SELECT DISTINCT t.id FROM "Team" t
    INNER JOIN "InvestorProfile" ip ON t."investorProfileId" = ip.uid
    WHERE ${Prisma.join(matches, ' OR ')}
  `;
  return { id: { in: rows.map((row) => row.id) } };
}
