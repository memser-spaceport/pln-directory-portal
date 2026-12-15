import { Prisma, TeamStatus } from '@prisma/client';

import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../teams/team-public-visibility';

/** The teams figure on a Members collection header. The Teams list uses this same where. */
export function countedMemberTeamsWhere(memberWhere: Prisma.MemberWhereInput): Prisma.TeamWhereInput {
  return {
    AND: [
      PUBLICLY_VISIBLE_TEAM_WHERE,
      { status: { not: TeamStatus.INACTIVE } },
      { teamMemberRoles: { some: { mainTeam: true, member: memberWhere } } },
    ],
  };
}

/** The projects figure on a Members collection header. The Projects list uses this same where. */
export function countedMemberProjectsWhere(memberWhere: Prisma.MemberWhereInput): Prisma.ProjectWhereInput {
  return { contributions: { some: { member: memberWhere } } };
}
