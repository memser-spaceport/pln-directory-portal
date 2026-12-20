import { Prisma, TeamStatus } from '@prisma/client';

import { PUBLICLY_VISIBLE_TEAM_WHERE } from './team-public-visibility';

/** Teams a Members collection header counts: publicly visible (access level not `L0`, or none) and not deleted. */
export const LISTED_TEAM_CONDITIONS: Prisma.TeamWhereInput[] = [
  PUBLICLY_VISIBLE_TEAM_WHERE,
  { status: { not: TeamStatus.INACTIVE } },
];
