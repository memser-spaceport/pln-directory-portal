import { Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient;
type JoinedAt = { teamUid: string; joinedAt: Date | null };

/**
 * `TeamMemberRole.joinedAt` (LAB-3815) is for the reviewers of a Team Admin request only. It is `@ignore` in the Prisma
 * schema, so that no other read can return it, and this file is the one place that reads and writes it.
 */
export async function joinedAtOnTeam(db: Db, teamUid: string, memberUids: string[]): Promise<Map<string, Date | null>> {
  if (memberUids.length === 0) return new Map();
  const rows = await db.$queryRaw<{ memberUid: string; joinedAt: Date | null }[]>`
    SELECT "memberUid", "joinedAt" FROM "TeamMemberRole"
    WHERE "teamUid" = ${teamUid} AND "memberUid" IN (${Prisma.join(memberUids)})`;
  return new Map(rows.map((row) => [row.memberUid, row.joinedAt]));
}

/** For a save that deletes the role rows of a member and writes them again: read before, `keepJoinedAt` after. */
export async function joinedAtOfMember(db: Db, memberUid: string): Promise<JoinedAt[]> {
  return db.$queryRaw<JoinedAt[]>`SELECT "teamUid", "joinedAt" FROM "TeamMemberRole" WHERE "memberUid" = ${memberUid}`;
}

export async function keepJoinedAt(db: Db, memberUid: string, before: JoinedAt[]): Promise<void> {
  for (const { teamUid, joinedAt } of before) {
    // Prisma sends a Date with a time zone; the column has none and holds UTC.
    await db.$executeRaw`UPDATE "TeamMemberRole" SET "joinedAt" = ${joinedAt}::timestamptz AT TIME ZONE 'UTC'
      WHERE "memberUid" = ${memberUid} AND "teamUid" = ${teamUid}`;
  }
}

/** For an import, as the last write of its transaction: `now()` is the same in all of it, so only its new rows match. */
export function forgetJoinedAtOfThisTransaction(db: Db) {
  return db.$executeRaw`UPDATE "TeamMemberRole" SET "joinedAt" = NULL
    WHERE "joinedAt" = (now() AT TIME ZONE 'UTC')::timestamp(3)`;
}
