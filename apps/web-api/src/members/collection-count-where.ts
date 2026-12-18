import { Prisma } from '@prisma/client';

import { LISTED_TEAM_CONDITIONS } from '../teams/listed-team-conditions';

/** The teams figure on a Members collection header. The Teams list uses this same where. */
export function countedMemberTeamsWhere(memberWhere: Prisma.MemberWhereInput): Prisma.TeamWhereInput {
  return {
    AND: [...LISTED_TEAM_CONDITIONS, { teamMemberRoles: { some: { mainTeam: true, member: memberWhere } } }],
  };
}

/** The projects figure on a Members collection header. The Projects list uses this same where. */
export function countedMemberProjectsWhere(memberWhere: Prisma.MemberWhereInput): Prisma.ProjectWhereInput {
  return { contributions: { some: { member: memberWhere } } };
}
