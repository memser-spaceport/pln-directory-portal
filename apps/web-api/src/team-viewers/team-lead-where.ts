import type { Prisma } from '@prisma/client';

/**
 * Who is a team lead now (LAB-3534 R1, LAB-3818): a lead role with no end date or one in the future. The same rule as
 * `teamStanding`, for a query. The activation emails to leads use it with `LIVE_TEAM_WHERE`.
 */
export function currentTeamLeadRoleWhere(now: Date) {
  const notEnded: Prisma.TeamMemberRoleWhereInput[] = [{ endDate: null }, { endDate: { gt: now } }];
  return { teamLead: true, OR: notEnded };
}

/** The teams whose leads count. */
export const LIVE_TEAM_WHERE: Prisma.TeamWhereInput = { status: { not: 'INACTIVE' } };
