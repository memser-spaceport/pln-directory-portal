import type { Prisma } from '@prisma/client';

/**
 * Who is a team lead for the activation emails to leads (LAB-3534 R1; F1 and "Update your team"): a lead role with no
 * end date or one in the future. Use it with `LIVE_TEAM_WHERE`.
 */
export function currentTeamLeadRoleWhere(now: Date) {
  const notEnded: Prisma.TeamMemberRoleWhereInput[] = [{ endDate: null }, { endDate: { gt: now } }];
  return { teamLead: true, OR: notEnded };
}

/** The teams whose leads count. */
export const LIVE_TEAM_WHERE: Prisma.TeamWhereInput = { status: { not: 'INACTIVE' } };
