import { Prisma, TeamStatus } from '@prisma/client';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../teams/team-public-visibility';

/** Closed teams a member profile may show: `INACTIVE`, but not deleted by an admin (`L0`). */
const CLOSED_TEAM_WHERE: Prisma.TeamWhereInput = {
  AND: [{ status: TeamStatus.INACTIVE }, PUBLICLY_VISIBLE_TEAM_WHERE],
};

/** The member's roles in closed teams, for `inactiveTeamMemberRoles` of `GET /v1/members/:uid` (LAB-3813). */
export function findClosedTeamRoles(prisma: Prisma.TransactionClient, memberUid: string) {
  return prisma.teamMemberRole.findMany({
    where: { memberUid, team: CLOSED_TEAM_WHERE },
    select: {
      teamUid: true,
      role: true,
      team: { select: { uid: true, name: true, logo: { select: { url: true } } } },
    },
    orderBy: { team: { name: 'asc' } },
  });
}

/**
 * The existing roles a profile save may change. Profile forms never receive `INACTIVE` teams, so a role in such a team
 * that the request does not list is left out here, and the save does not delete it.
 */
export async function rolesOpenToProfileSave<T extends { teamUid: string }>(
  tx: Prisma.TransactionClient,
  memberUid: string,
  existingRoles: T[],
  requestedRoles: { teamUid: string }[]
): Promise<T[]> {
  const inactive = await tx.teamMemberRole.findMany({
    where: { memberUid, team: { status: TeamStatus.INACTIVE } },
    select: { teamUid: true },
  });
  const inactiveUids = new Set(inactive.map(({ teamUid }) => teamUid));
  const requestedUids = new Set(requestedRoles.map(({ teamUid }) => teamUid));
  return existingRoles.filter(({ teamUid }) => !inactiveUids.has(teamUid) || requestedUids.has(teamUid));
}
