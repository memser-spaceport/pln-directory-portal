/**
 * Pure parts of `backfill-member-profile-anon-views.ts`. The HogQL and the 10-second window are the signed-in
 * backfill's (`backfill-member-profile-views.util.ts`): one `$pageview` query, then this file keeps the rows whose
 * `distinct_id` is not a member uid.
 */

import { ANON_NEW_VISITORS_PER_PROFILE_PER_DAY } from '../anon-views/anon-views.util';
import { BackfillRow } from './backfill-member-profile-views.util';

export type AnonBackfillRow = {
  profileUid: string;
  visitorHash: string;
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  views: number;
  lastViewedAt: Date;
};

/**
 * Rows for visitors who were not signed in: the profile exists, and `distinct_id` is not a member uid. A member uid
 * is the signed-in backfill's viewer, including a deleted or rejected member, so the same visit is not stored twice.
 */
export function anonymousCandidates(
  rows: BackfillRow[],
  memberUids: Set<string>,
  profileUids: Set<string>
): BackfillRow[] {
  return rows.filter((row) => profileUids.has(row.profileUid) && !memberUids.has(row.viewerUid));
}

/**
 * The live cap (`ANON_NEW_VISITORS_PER_PROFILE_PER_DAY`): at most this many visitors per profile per UTC day.
 * The kept set is the first ids in sort order, so a rerun writes the same rows.
 */
export function capAnonVisitors(rows: BackfillRow[], cap = ANON_NEW_VISITORS_PER_PROFILE_PER_DAY): BackfillRow[] {
  const groups = new Map<string, BackfillRow[]>();
  for (const row of rows) {
    const key = `${row.profileUid}\u0000${row.day}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const kept: BackfillRow[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.viewerUid.localeCompare(b.viewerUid));
    kept.push(...group.slice(0, cap));
  }
  return kept;
}

type RawExecutor = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number> | PromiseLike<number>;
};

/**
 * Writes one backfilled anonymous row. Idempotent: an existing row keeps the larger view count and the later last
 * view. The hash is of the PostHog `distinct_id`, not the `plVisitorId` cookie, so a later signed-out visit with the
 * cookie is a different visitor.
 */
export function upsertAnonBackfillRow(prisma: RawExecutor, row: AnonBackfillRow): PromiseLike<number> {
  return prisma.$executeRaw`
    INSERT INTO "MemberProfileAnonViewDay" ("profileUid", "visitorHash", "day", "views", "lastViewedAt")
    VALUES (
      ${row.profileUid},
      ${row.visitorHash},
      ${row.day}::date,
      ${row.views}::int,
      ${row.lastViewedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'
    )
    ON CONFLICT ("profileUid", "visitorHash", "day")
    DO UPDATE SET
      "views" = GREATEST("MemberProfileAnonViewDay"."views", EXCLUDED."views"),
      "lastViewedAt" = GREATEST("MemberProfileAnonViewDay"."lastViewedAt", EXCLUDED."lastViewedAt")
  `;
}
