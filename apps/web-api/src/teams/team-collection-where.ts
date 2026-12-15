import { Prisma } from '@prisma/client';

import { PrismaService } from '../shared/prisma.service';
import { TeamSearchFilters } from './team-search-filters';
import { teamSearchWhere } from './team-search-where';

/** A Teams collection header. `recent` is New this month. */
export const TEAM_COLLECTIONS = ['startups', 'funds', 'research', 'recent'] as const;

export type TeamCollection = (typeof TEAM_COLLECTIONS)[number];

/** The same tags as the Teams "Research teams" pill. */
const RESEARCH_TAGS = 'DeSci|BCI';

const TEAM_COLLECTION_FILTERS: Record<TeamCollection, TeamSearchFilters> = {
  startups: { startups: 'true' },
  funds: { isFund: 'true' },
  research: { tags: RESEARCH_TAGS },
  recent: { isRecent: 'true' },
};

export function isTeamCollection(value: string | undefined): value is TeamCollection {
  return (TEAM_COLLECTIONS as readonly string[]).includes(value ?? '');
}

/** The teams a Teams collection header counts. Members and Projects reuse this where. */
export async function teamCollectionTeamWhere(
  prisma: Pick<PrismaService, '$queryRaw'>,
  source: string | undefined
): Promise<Prisma.TeamWhereInput | undefined> {
  if (!isTeamCollection(source)) {
    return undefined;
  }
  return teamSearchWhere({
    prisma,
    logger: { info() {} },
    filters: TEAM_COLLECTION_FILTERS[source],
  });
}

/** A current role on one of those teams. The member list also keeps the directory-listed rule. */
export function teamCollectionMemberRoleWhere(
  teamWhere: Prisma.TeamWhereInput,
  now = new Date()
): Prisma.MemberWhereInput {
  return {
    teamMemberRoles: {
      some: {
        team: teamWhere,
        OR: [{ endDate: null }, { endDate: { gte: now } }],
      },
    },
  };
}

/** A project one of those teams maintains or contributes to. */
export function teamCollectionProjectsWhere(teamWhere: Prisma.TeamWhereInput): Prisma.ProjectWhereInput {
  return { OR: [{ maintainingTeam: teamWhere }, { contributingTeams: { some: teamWhere } }] };
}
