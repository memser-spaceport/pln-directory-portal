/**
 * Pure parts of `backfill-member-profile-views.ts` (LAB-3546), kept apart so the spec can load them without running
 * the script.
 */

/** How many UTC days the backfill reads, today included. */
export const BACKFILL_DAYS = 30;

/** PostHog answers at most this many rows to one query with an explicit LIMIT. */
export const HOGQL_ROW_LIMIT = 50000;

/**
 * Two `$pageview` events of one member on one profile less than this many seconds apart are one view. The web app
 * sends two on a full page load: posthog-js `capture_pageview` (on by default) and the manual capture in
 * `PostHogPageview`. A client-side visit sends one. Same value as the live endpoint.
 */
export const DUPLICATE_WINDOW_SECONDS = 10;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PROFILE_PATH = /^\/members\/([^/]+)\/?$/;

export type BackfillRow = {
  profileUid: string;
  viewerUid: string;
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  views: number;
  lastViewedAt: Date;
};

/**
 * The member uid of a profile page: `/members/<uid>` or `/members/<uid>/`. Subpages are not profile views.
 * Words such as `add` pass here and are dropped later because no member has that uid.
 */
export function profileUidFromPath(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const match = PROFILE_PATH.exec(path);
  return match ? match[1] : null;
}

/** The last `count` UTC days as `YYYY-MM-DD`, oldest first, ending with the UTC day of `now`. */
export function backfillDays(now: Date, count = BACKFILL_DAYS): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days: string[] = [];
  for (let offset = count - 1; offset >= 0; offset--) {
    days.push(new Date(today - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * HogQL for one UTC day: per page path and person, the deduplicated view count, the raw event count and the last view
 * (Unix seconds). One day per query keeps each answer far below `HOGQL_ROW_LIMIT`. Day bounds name UTC explicitly,
 * because HogQL reads date literals in the project time zone. `distinct_id` is the member uid once signed in.
 */
export function memberProfileViewsQuery(day: string): string {
  if (!DAY_PATTERN.test(day)) {
    throw new Error(`Invalid day: ${day}`);
  }
  return `
    SELECT
      properties.$pathname AS path,
      distinct_id AS viewer_uid,
      uniqExact(intDiv(toUnixTimestamp(timestamp), ${DUPLICATE_WINDOW_SECONDS})) AS views,
      count() AS events,
      toUnixTimestamp(max(timestamp)) AS last_viewed
    FROM events
    WHERE event = '$pageview'
      AND timestamp >= toDateTime('${day} 00:00:00', 'UTC')
      AND timestamp < toDateTime('${day} 00:00:00', 'UTC') + INTERVAL 1 DAY
      AND match(properties.$pathname, '^/members/[^/]+/?$')
    GROUP BY path, viewer_uid
    LIMIT ${HOGQL_ROW_LIMIT}
  `;
}

/**
 * Turns the rows of `memberProfileViewsQuery(day)` into one row per profile and viewer. Merges `/members/<uid>` with
 * `/members/<uid>/` (views add up, the last view is the latest). A viewer's own profile is dropped.
 */
export function aggregateDayRows(day: string, rows: unknown[][]): { rows: BackfillRow[]; events: number } {
  const merged = new Map<string, BackfillRow>();
  let events = 0;
  for (const [path, viewerUid, views, rowEvents, lastViewed] of rows) {
    const profileUid = profileUidFromPath(path);
    const viewCount = Math.trunc(Number(views));
    const lastViewedAt = new Date(Number(lastViewed) * 1000);
    if (!profileUid || typeof viewerUid !== 'string' || !viewerUid || viewerUid === profileUid) continue;
    if (!(viewCount > 0) || Number.isNaN(lastViewedAt.getTime())) continue;
    events += Math.trunc(Number(rowEvents)) || 0;
    const key = `${profileUid}\u0000${viewerUid}`;
    const existing = merged.get(key);
    if (existing) {
      existing.views += viewCount;
      if (lastViewedAt > existing.lastViewedAt) existing.lastViewedAt = lastViewedAt;
    } else {
      merged.set(key, { profileUid, viewerUid, day, views: viewCount, lastViewedAt });
    }
  }
  return { rows: [...merged.values()], events };
}

/** Keeps the rows whose profile and viewer pass the same rule as the live endpoint (see `loadEligibleUids`). */
export function keepEligible(rows: BackfillRow[], profileUids: Set<string>, viewerUids: Set<string>): BackfillRow[] {
  return rows.filter((row) => profileUids.has(row.profileUid) && viewerUids.has(row.viewerUid));
}

type RawExecutor = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number> | PromiseLike<number>;
};

/**
 * Writes one backfilled row. Idempotent: an existing row keeps the larger view count and the later last view, so a
 * rerun, or a day that the live endpoint already counted, never adds views twice.
 */
export function upsertBackfillRow(prisma: RawExecutor, row: BackfillRow): PromiseLike<number> {
  return prisma.$executeRaw`
    INSERT INTO "MemberProfileViewDay" ("profileUid", "viewerUid", "day", "views", "lastViewedAt")
    VALUES (
      ${row.profileUid},
      ${row.viewerUid},
      ${row.day}::date,
      ${row.views}::int,
      ${row.lastViewedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'
    )
    ON CONFLICT ("profileUid", "viewerUid", "day")
    DO UPDATE SET
      "views" = GREATEST("MemberProfileViewDay"."views", EXCLUDED."views"),
      "lastViewedAt" = GREATEST("MemberProfileViewDay"."lastViewedAt", EXCLUDED."lastViewedAt")
  `;
}
