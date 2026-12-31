import { Prisma, TeamStatus } from '@prisma/client';
import type { TeamSearchOptions } from './team-search-filters';

/** The teams that the Teams page lists before any filter: not `L0`, and active unless a Directory Admin asks otherwise. */
export function listedTeamWhere(statusFilter: TeamSearchOptions['statusFilter'] = 'ACTIVE'): Prisma.TeamWhereInput {
  const accessLevel = { not: 'L0' };
  if (statusFilter === 'ALL') return { accessLevel };
  if (statusFilter === 'INACTIVE') return { accessLevel, status: TeamStatus.INACTIVE };
  return { accessLevel, status: { not: TeamStatus.INACTIVE } };
}

/**
 * The teams under each option of a Teams page filter (`?type=Team`), whose number the page shows (LAB-3838). The options
 * themselves are never left out: a form reads the same routes without `type`.
 */
export function optionTeamWhere(query: { plnFriend?: string }): Prisma.TeamWhereInput {
  const { plnFriend } = query;
  return { ...listedTeamWhere(), ...(plnFriend === undefined ? {} : { plnFriend: plnFriend === 'true' }) };
}
