/**
 * Pure parts of `backfill-member-last-seen.ts`. The spec loads this file and does not run the script.
 */
import { Prisma } from '@prisma/client';

/** How many UTC days the backfill reads, today included. Covers the J3 30-day visit check and the 90-day signal clock. */
export const LAST_SEEN_BACKFILL_DAYS = 90;

/** PostHog answers at most this many rows to one query with an explicit LIMIT. */
export const HOGQL_ROW_LIMIT = 50000;

/** Members written in one statement. */
export const LAST_SEEN_WRITE_BATCH = 200;

/**
 * Hosts of the production site. Dev and localhost stay out, so a dev session does not stamp a production member.
 * Team-profile pageviews in Dec 2026 were on `os.pl.xyz`.
 */
export const SITE_HOSTS = ['os.pl.xyz', 'www.plnetwork.io', 'directory.plnetwork.io', 'plnetwork.io'] as const;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type LastSeenRow = {
  memberUid: string;
  lastSeenAt: Date;
};

/** The last `count` UTC days as `YYYY-MM-DD`, oldest first, ending with the UTC day of `now`. */
export function lastSeenDays(now: Date, count = LAST_SEEN_BACKFILL_DAYS): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days: string[] = [];
  for (let offset = count - 1; offset >= 0; offset--) {
    days.push(new Date(today - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * HogQL for one UTC day: the latest event time per `distinct_id`. The web app identifies a member by uid, so
 * `distinct_id` is the member uid once they are signed in. MCP events are skipped, matching `LastSeenInterceptor`.
 * Day bounds name UTC explicitly, because HogQL reads date literals in the project time zone.
 */
export function lastSeenQuery(day: string): string {
  if (!DAY_PATTERN.test(day)) {
    throw new Error(`Invalid day: ${day}`);
  }
  const hosts = SITE_HOSTS.map((host) => `'${host}'`).join(', ');
  return `
    SELECT
      distinct_id AS member_uid,
      count() AS events,
      toUnixTimestamp(max(timestamp)) AS last_seen
    FROM events
    WHERE timestamp >= toDateTime('${day} 00:00:00', 'UTC')
      AND timestamp < toDateTime('${day} 00:00:00', 'UTC') + INTERVAL 1 DAY
      AND NOT startsWith(event, 'mcp-')
      AND properties.$host IN (${hosts})
      AND distinct_id != ''
    GROUP BY member_uid
    LIMIT ${HOGQL_ROW_LIMIT}
  `;
}

/**
 * Merges one day of `lastSeenQuery` into `into`. Keeps the later time. Returns the day's member rows and event count.
 */
export function mergeLastSeen(
  into: Map<string, LastSeenRow>,
  rows: unknown[][]
): { members: number; events: number } {
  let members = 0;
  let events = 0;
  for (const [memberUid, rowEvents, lastSeen] of rows) {
    const at = new Date(Number(lastSeen) * 1000);
    const count = Math.trunc(Number(rowEvents)) || 0;
    if (typeof memberUid !== 'string' || !memberUid || !(count > 0) || Number.isNaN(at.getTime())) continue;
    events += count;
    members += 1;
    const existing = into.get(memberUid);
    if (!existing || at > existing.lastSeenAt) into.set(memberUid, { memberUid, lastSeenAt: at });
  }
  return { members, events };
}

/** Rows whose member uid is in `memberUids`, sorted by uid. */
export function keepMembers(rows: LastSeenRow[], memberUids: Set<string>): LastSeenRow[] {
  return rows.filter((row) => memberUids.has(row.memberUid)).sort((a, b) => a.memberUid.localeCompare(b.memberUid));
}

/**
 * How many stamps would move `lastSeenAt` forward. A missing row or an older stamp is a set. An equal or later stamp
 * stays. This is the same rule as the `GREATEST` write.
 */
export function lastSeenPlan(
  rows: LastSeenRow[],
  current: Map<string, Date | null>
): { set: number; kept: number } {
  let set = 0;
  let kept = 0;
  for (const row of rows) {
    const existing = current.get(row.memberUid);
    if (existing && existing.getTime() >= row.lastSeenAt.getTime()) kept += 1;
    else set += 1;
  }
  return { set, kept };
}

type RawExecutor = {
  $executeRaw: (query: Prisma.Sql) => Promise<number> | PromiseLike<number>;
};

/**
 * Writes one batch. Idempotent: `GREATEST` keeps the later `lastSeenAt`, so a rerun or a live stamp cannot move the
 * time backwards. `profileUpdatedAt` is left alone. `ActivationEmailSend` is not written.
 */
export function upsertLastSeenBatch(prisma: RawExecutor, rows: LastSeenRow[]): PromiseLike<number> {
  if (!rows.length) return Promise.resolve(0);
  const values = Prisma.join(rows.map((row) => Prisma.sql`(${row.memberUid}, ${row.lastSeenAt})`));
  return prisma.$executeRaw(Prisma.sql`
    INSERT INTO "MemberActivity" ("memberUid", "lastSeenAt")
    VALUES ${values}
    ON CONFLICT ("memberUid") DO UPDATE SET
      "lastSeenAt" = GREATEST("MemberActivity"."lastSeenAt", EXCLUDED."lastSeenAt")
  `);
}
