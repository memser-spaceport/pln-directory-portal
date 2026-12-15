import { Prisma } from '@prisma/client';

/** A role is current while `endDate` is null or not before `now`. */
export function currentTeamRoleWhere(now: Date): Prisma.TeamMemberRoleWhereInput {
  return { OR: [{ endDate: null }, { endDate: { gte: now } }] };
}
