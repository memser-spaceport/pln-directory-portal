import { Prisma } from '@prisma/client';

import { RESEARCH_TEAM_TAGS } from './member-search.constants';

export function researchTeamWhere(): Prisma.TeamWhereInput {
  return { industryTags: { some: { title: { in: [...RESEARCH_TEAM_TAGS], mode: 'insensitive' } } } };
}
