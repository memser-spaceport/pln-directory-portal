import { Prisma } from '@prisma/client';
import { PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL } from '../teams/team-public-visibility';

/**
 * Access levels the activity scorecard does not check (LAB-3741): L0 teams are hidden from the public, so
 * closing them changes nothing for users, and Rejected teams were never accepted.
 */
export const SCORECARD_EXCLUDED_ACCESS_LEVELS: readonly string[] = [PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL, 'Rejected'];

/** True when a team with this access level is not checked. A team with no access level is checked. */
export function isScorecardExcludedAccessLevel(accessLevel: string | null | undefined): boolean {
  return !!accessLevel && SCORECARD_EXCLUDED_ACCESS_LEVELS.includes(accessLevel);
}

/**
 * Teams the scorecard checks, as a query. `accessLevel` is nullable and SQL's `NOT IN` drops NULL rows,
 * so null is matched explicitly.
 */
export const SCORECARD_CHECKED_TEAM_WHERE: Prisma.TeamWhereInput = {
  OR: [{ accessLevel: null }, { accessLevel: { notIn: [...SCORECARD_EXCLUDED_ACCESS_LEVELS] } }],
};

/** Teams the scorecard does not check, as a query. */
export const SCORECARD_EXCLUDED_TEAM_WHERE: Prisma.TeamWhereInput = {
  accessLevel: { in: [...SCORECARD_EXCLUDED_ACCESS_LEVELS] },
};

/** Team priority with the schema default for a missing value: 1 is the most important, 99 the least. */
export const DEFAULT_TEAM_PRIORITY = 99;
export const teamPriority = (priority: number | null | undefined): number => priority ?? DEFAULT_TEAM_PRIORITY;
