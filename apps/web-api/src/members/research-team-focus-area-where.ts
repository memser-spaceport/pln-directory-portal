import { Prisma } from '@prisma/client';

import { LISTED_TEAM_CONDITIONS } from '../teams/listed-team-conditions';
import { currentTeamRoleWhere } from './current-team-role-where';
import { researchTeamWhere } from './research-team-where';

/** Members with a current role on a listed Research team in one of these top-level focus areas. */
export function researchTeamFocusAreaWhere(titles: string[], now: Date): Prisma.MemberWhereInput {
  return {
    teamMemberRoles: {
      some: {
        AND: [
          currentTeamRoleWhere(now),
          {
            team: {
              AND: [
                researchTeamWhere(),
                ...LISTED_TEAM_CONDITIONS,
                { teamFocusAreas: { some: { ancestorArea: { title: { in: titles, mode: 'insensitive' } } } } },
              ],
            },
          },
        ],
      },
    },
  };
}
