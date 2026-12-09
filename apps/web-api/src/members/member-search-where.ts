import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import { MemberSearchFilters } from './member-search-filters';
import { directoryListedMemberWhere } from './member-visibility';
import { investorMemberWhere } from './member-investor-where';
import { recentMemberWhere } from './member-recent-where';

type RawQueryPrisma = Pick<PrismaService, '$queryRaw'>;

/**
 * The member set `GET /v1/members-search` lists and `GET /v1/members-search/stats` counts. Both must use this one
 * where, so the stats never count a member the list would not show.
 */
export async function memberSearchWhere(
  prisma: RawQueryPrisma,
  filters: MemberSearchFilters
): Promise<Prisma.MemberWhereInput> {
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
  ];
  return { AND: conditions.filter((condition): condition is Prisma.MemberWhereInput => Boolean(condition)) };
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
    ['ohInterest', 'ohHelpWith', 'customSkills'].map((column) => memberIdsWithArrayItemLike(prisma, column, topics))
  );
  return rows.flat().map((row) => row.id);
}

function memberIdsWithArrayItemLike(prisma: RawQueryPrisma, column: string, topics: string[]) {
  return prisma.$queryRaw<{ id: number }[]>`
    SELECT DISTINCT id FROM "Member"
    WHERE ${Prisma.raw(
      topics
        .map(
          (topic) => `
          EXISTS (
            SELECT 1 FROM unnest("${column}") AS item
            WHERE LOWER(item) LIKE LOWER('%${topic.replace(/'/g, "''")}%')
          )
        `
        )
        .join(' OR ')
    )}
  `;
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
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    SELECT DISTINCT m.id FROM "Member" m
    INNER JOIN "InvestorProfile" ip ON m."investorProfileId" = ip.uid
    WHERE ${Prisma.raw(
      toArray(investmentFocus)
        .map(
          (focus) => `
          EXISTS (
            SELECT 1 FROM unnest(ip."investmentFocus") AS focus_item
            WHERE LOWER(focus_item) LIKE LOWER('%${focus.replace(/'/g, "''")}%')
          )
        `
        )
        .join(' OR ')
    )}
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
