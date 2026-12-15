import { PrismaService } from '../shared/prisma.service';
import { MemberSearchFilters } from './member-search-filters';
import { memberSearchWhere } from './member-search-where';
import { researchTeamFocusAreaWhere } from './research-team-focus-area-where';

type FacetPrisma = Pick<PrismaService, '$queryRaw' | 'member' | 'focusArea'>;

interface Input {
  prisma: FacetPrisma;
  filters: MemberSearchFilters;
}

/**
 * The Researchers "Team focus area" options: per top-level focus area, the members `GET /v1/members-search` lists
 * for these filters with that one area selected. The selected areas are ignored, so the options do not shrink to them.
 */
export async function memberResearchFocusAreaCounts(input: Input) {
  const { prisma, filters } = input;
  const now = new Date();
  const [where, areas] = await Promise.all([
    memberSearchWhere(prisma, { ...filters, collection: 'researchers', researchFocusAreas: undefined }),
    prisma.focusArea.findMany({ where: { parentUid: null }, select: { title: true } }),
  ]);
  const counted = await Promise.all(
    areas.map(async ({ title }) => ({
      title,
      count: await prisma.member.count({ where: { AND: [where, researchTeamFocusAreaWhere([title], now)] } }),
    }))
  );
  const items = counted
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
  return { items };
}
