import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import { MemberSearchFilters } from './member-search-filters';
import { directoryListedMemberWhere } from './member-visibility';
import { investorMemberWhere } from './member-investor-where';
import { memberCollectionWhere } from './member-collection-where';
import { recentMemberWhere } from './member-recent-where';
import { researchFocusAreasWhere } from './research-focus-areas-where';
import { teamCollectionMemberRoleWhere, teamCollectionTeamWhere } from '../teams/team-collection-where';

type RawQueryPrisma = Pick<PrismaService, '$queryRaw'>;

const TOPIC_COLUMNS = ['ohInterest', 'ohHelpWith', 'customSkills'] as const;

/**
 * The member set `GET /v1/members-search` lists and `GET /v1/members-search/stats` counts. Both must use this one
 * where, so the stats never count a member the list would not show.
 */
export async function memberSearchWhere(
  prisma: RawQueryPrisma,
  filters: MemberSearchFilters
): Promise<Prisma.MemberWhereInput> {
  const now = new Date();
  const conditions = [
    directoryListedMemberWhere(),
    filters.hasOfficeHours ? officeHoursWhere() : undefined,
    await topicsWhere(prisma, filters.topics),
    rolesWhere(filters.roles),
    searchWhere(filters.search),
    filters.isInvestor ? investorMemberWhere() : undefined,
    investorTypeWhere(filters.investorType),
    typicalCheckSizeWhere(filters),
    await investmentFocusWhere(prisma, filters.investmentFocus),
    isTrue(filters.isPortCoFounder) ? portCoFounderWhere() : undefined,
    isTrue(filters.isRecent) ? recentMemberWhere() : undefined,
    memberCollectionWhere(filters.collection, now),
    await teamCollectionMemberWhere(prisma, filters.teamCollection),
    researchFocusAreasWhere(filters.researchFocusAreas, now),
  ];
  return { AND: conditions.filter((condition): condition is Prisma.MemberWhereInput => Boolean(condition)) };
}

async function teamCollectionMemberWhere(
  prisma: RawQueryPrisma,
  source: string | undefined
): Promise<Prisma.MemberWhereInput | undefined> {
  const teamWhere = await teamCollectionTeamWhere(prisma, source);
  if (!teamWhere) {
    return undefined;
  }
  return teamCollectionMemberRoleWhere(teamWhere);
}

function isTrue(value: unknown) {
  return value === true || value === 'true';
}

// Query params arrive as a plain string when the key is given once.
function toArray<T>(value: T[] | T): T[] {
  return Array.isArray(value) ? value : [value];
}

function officeHoursWhere(): Prisma.MemberWhereInput {
  return { AND: [{ officeHours: { not: null } }, { officeHours: { not: '' } }] };
}

async function topicsWhere(prisma: RawQueryPrisma, topics?: string[]): Promise<Prisma.MemberWhereInput | undefined> {
  if (!topics || topics.length === 0) {
    return undefined;
  }
  const topicsArray = toArray(topics);
  const conditions: Prisma.MemberWhereInput[] = [
    { skills: { some: { title: { in: topicsArray, mode: 'insensitive' } } } },
    { experiences: { some: { title: { in: topicsArray, mode: 'insensitive' } } } },
  ];
  const memberIds = await topicMemberIds(prisma, topicsArray);
  if (memberIds.length > 0) {
    conditions.push({ id: { in: memberIds } });
  }
  return { OR: conditions };
}

async function topicMemberIds(prisma: RawQueryPrisma, topics: string[]): Promise<number[]> {
  const rows = await Promise.all(
    TOPIC_COLUMNS.map((column) => memberIdsWithArrayItemLike({ prisma, column, patterns: topics }))
  );
  return rows.flat().map((row) => row.id);
}

interface Input {
  prisma: RawQueryPrisma;
  column: typeof TOPIC_COLUMNS[number];
  patterns: string[];
}

function memberIdsWithArrayItemLike(input: Input) {
  const { prisma, column, patterns } = input;
  const matches = patterns.map(
    (pattern) => Prisma.sql`EXISTS (
      SELECT 1 FROM unnest(${Prisma.raw(`"${column}"`)}) AS item
      WHERE LOWER(item) LIKE LOWER(${containsPattern(pattern)})
    )`
  );
  return prisma.$queryRaw<{ id: number }[]>`
    SELECT DISTINCT id FROM "Member"
    WHERE ${Prisma.join(matches, ' OR ')}
  `;
}

// `%` and `_` in the value stay wildcards, as they were before the value became a parameter.
function containsPattern(value: string) {
  return `%${value}%`;
}

function rolesWhere(roles?: string[]): Prisma.MemberWhereInput | undefined {
  if (!roles || roles.length === 0) {
    return undefined;
  }
  const rolesArray = toArray(roles);
  return {
    OR: [
      { teamMemberRoles: { some: { role: { in: rolesArray, mode: 'insensitive' } } } },
      { experiences: { some: { title: { in: rolesArray, mode: 'insensitive' } } } },
      { projectContributions: { some: { role: { in: rolesArray, mode: 'insensitive' } } } },
    ],
  };
}

function searchWhere(search?: string): Prisma.MemberWhereInput | undefined {
  const searchTerm = search?.trim();
  if (!searchTerm) {
    return undefined;
  }
  return {
    OR: [
      { name: { contains: searchTerm, mode: 'insensitive' } },
      { teamMemberRoles: { some: { team: { name: { contains: searchTerm, mode: 'insensitive' } } } } },
    ],
  };
}

function investorTypeWhere(investorType?: MemberSearchFilters['investorType']): Prisma.MemberWhereInput | undefined {
  if (!investorType || investorType.length === 0) {
    return undefined;
  }
  return { investorProfile: { type: { in: toArray(investorType) } } };
}

function typicalCheckSizeWhere(filters: MemberSearchFilters): Prisma.MemberWhereInput | undefined {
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

async function investmentFocusWhere(
  prisma: RawQueryPrisma,
  investmentFocus?: string[]
): Promise<Prisma.MemberWhereInput | undefined> {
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
    SELECT DISTINCT m.id FROM "Member" m
    INNER JOIN "InvestorProfile" ip ON m."investorProfileId" = ip.uid
    WHERE ${Prisma.join(matches, ' OR ')}
  `;
  return { id: { in: rows.map((row) => row.id) } };
}

function portCoFounderWhere(): Prisma.MemberWhereInput {
  return {
    teamMemberRoles: {
      some: {
        teamLead: true,
        team: {
          accessLevel: { not: 'L0' },
          communityAffiliations: { some: { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION } },
        },
      },
    },
  };
}
