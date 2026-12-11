import { Prisma, TeamStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL } from '../teams/team-public-visibility';

interface Input {
  prisma: Pick<PrismaService, '$queryRaw'>;
  uids: string[];
  skip: number;
  take: number;
  now: Date;
}

/** One page of `uids` by their current main team's priority (none last), then name and uid. */
export async function memberPriorityOrder(input: Input): Promise<string[]> {
  const { prisma, uids, skip, take, now } = input;
  if (uids.length === 0) {
    return [];
  }
  const rows = await prisma.$queryRaw<{ uid: string }[]>`
    WITH main_team AS (${mainTeamPrioritySql({ uids, now })})
    SELECT m.uid FROM "Member" m
    LEFT JOIN main_team mt ON mt.member_uid = m.uid
    WHERE m.uid = ANY(${uids}::text[])
    ORDER BY mt.priority ASC NULLS LAST, m.name ASC, m.uid ASC
    OFFSET ${skip} LIMIT ${take}
  `;
  return rows.map((row) => row.uid);
}

// A hidden main team (L0 or inactive) doesn't rank its member: the list doesn't show it.
// `TeamMemberRole.endDate` is `timestamp` without zone holding UTC; an ISO string cast to `timestamp` keeps the UTC
// wall time whatever the session time zone is. A role that ends today still counts (`>=`).
function mainTeamPrioritySql(input: { uids: string[]; now: Date }) {
  const { uids, now } = input;
  return Prisma.sql`
    SELECT tmr."memberUid" AS member_uid, MIN(t.priority) AS priority
    FROM "TeamMemberRole" tmr
    JOIN "Team" t ON t.uid = tmr."teamUid"
    WHERE tmr."memberUid" = ANY(${uids}::text[])
      AND tmr."mainTeam" = true
      AND (tmr."endDate" IS NULL OR tmr."endDate" >= ${now.toISOString()}::timestamp)
      AND t."accessLevel" IS DISTINCT FROM ${PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL}
      AND t.status <> ${TeamStatus.INACTIVE}::"TeamStatus"
    GROUP BY tmr."memberUid"
  `;
}
