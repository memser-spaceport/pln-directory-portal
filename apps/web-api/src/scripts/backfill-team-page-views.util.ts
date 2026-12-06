/**
 * Pure parts of `backfill-team-page-views.ts` (LAB-3507), kept apart so the spec can load them without running the
 * script.
 */

/** How many UTC days the backfill reads, today included. Matches `TEAM_VIEWERS_WINDOW_DAYS`. */
export const BACKFILL_DAYS = 60;

/** PostHog answers at most this many rows to one query with an explicit LIMIT. */
export const HOGQL_ROW_LIMIT = 50000;

/**
 * Two `$pageview` events of one member on one team page less than this many seconds apart are one view. The web app
 * sends two on a full page load: posthog-js `capture_pageview` (on by default) and the manual capture in
 * `PostHogPageview`. A client-side visit sends one.
 */
export const DUPLICATE_WINDOW_SECONDS = 10;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TEAM_PAGE_PATH = /^\/teams\/([^/]+)(?:\/.*)?$/;

export type BackfillRow = {
  teamUid: string;
  memberUid: string;
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  views: number;
  lastViewedAt: Date;
};

/**
 * The team uid of a team page: `/teams/<uid>`, `/teams/<uid>/`, or a subpage such as `/teams/<uid>/applicants`.
 * Words such as `add` or `browse` pass here and are dropped later because no team has that uid.
 */
export function teamUidFromPath(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const match = TEAM_PAGE_PATH.exec(path);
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
 * (Unix seconds). One day per query keeps each answer far below `HOGQL_ROW_LIMIT`; PostHog rejects OFFSET for
 * personal API keys. Day bounds name UTC explicitly, because HogQL reads date literals in the project time zone.
 * Members are identified in PostHog by their uid, so `distinct_id` is the member uid once they are signed in.
 */
export function teamPageViewsQuery(day: string): string {
  if (!DAY_PATTERN.test(day)) {
    throw new Error(`Invalid day: ${day}`);
  }
  return `
    SELECT
      properties.$pathname AS path,
      distinct_id AS member_uid,
      uniqExact(intDiv(toUnixTimestamp(timestamp), ${DUPLICATE_WINDOW_SECONDS})) AS views,
      count() AS events,
      toUnixTimestamp(max(timestamp)) AS last_viewed
    FROM events
    WHERE event = '$pageview'
      AND timestamp >= toDateTime('${day} 00:00:00', 'UTC')
      AND timestamp < toDateTime('${day} 00:00:00', 'UTC') + INTERVAL 1 DAY
      AND properties.$pathname LIKE '/teams/%'
    GROUP BY path, member_uid
    LIMIT ${HOGQL_ROW_LIMIT}
  `;
}

/** HogQL for one UTC day of job opening pages. The first column is the job uid, mapped to a team before the write. */
export function jobOpeningViewsQuery(day: string): string {
  assertDay(day);
  return groupedQuery(
    day,
    `event = '$pageview'
      AND match(properties.$pathname, '^/jobs/openings/[^/?]+')`,
    `extract(properties.$pathname, '^/jobs/openings/([^/?]+)')`
  );
}

/**
 * HogQL for one UTC day of opened team news items. A row click that opens the story is
 * `team-news-card-clicked` with `outcome = modal`. A deep link is `team-news-detail-modal-opened`.
 * The first column is the team uid.
 */
export function newsItemViewsQuery(day: string): string {
  assertDay(day);
  return groupedQuery(
    day,
    `(
        event = 'team-news-detail-modal-opened'
        OR (event = 'team-news-card-clicked' AND properties.outcome = 'modal')
      )`,
    `toString(properties.teamUid)`
  );
}

function assertDay(day: string): void {
  if (!DAY_PATTERN.test(day)) throw new Error(`Invalid day: ${day}`);
}

function groupedQuery(day: string, where: string, key: string): string {
  return `
    SELECT
      ${key} AS target_uid,
      distinct_id AS member_uid,
      uniqExact(intDiv(toUnixTimestamp(timestamp), ${DUPLICATE_WINDOW_SECONDS})) AS views,
      count() AS events,
      toUnixTimestamp(max(timestamp)) AS last_viewed
    FROM events
    WHERE ${where}
      AND timestamp >= toDateTime('${day} 00:00:00', 'UTC')
      AND timestamp < toDateTime('${day} 00:00:00', 'UTC') + INTERVAL 1 DAY
    GROUP BY target_uid, member_uid
    LIMIT ${HOGQL_ROW_LIMIT}
  `;
}

/**
 * Turns grouped HogQL rows into one row per target and member. For team pages the target is the team uid.
 * For job pages it is the job uid until the script maps it. Views of the same target and member add up.
 */
export function groupedViewRows(day: string, rows: unknown[][]): { rows: BackfillRow[]; events: number } {
  const merged = new Map<string, BackfillRow>();
  let events = 0;
  for (const [target, memberUid, views, rowEvents, lastViewed] of rows) {
    const viewCount = Math.trunc(Number(views));
    const lastViewedAt = new Date(Number(lastViewed) * 1000);
    if (typeof target !== 'string' || !target || typeof memberUid !== 'string' || !memberUid) continue;
    if (!(viewCount > 0) || Number.isNaN(lastViewedAt.getTime())) continue;
    events += Math.trunc(Number(rowEvents)) || 0;
    const key = `${target}\u0000${memberUid}`;
    const existing = merged.get(key);
    if (existing) {
      existing.views += viewCount;
      if (lastViewedAt > existing.lastViewedAt) existing.lastViewedAt = lastViewedAt;
    } else {
      merged.set(key, { teamUid: target, memberUid, day, views: viewCount, lastViewedAt });
    }
  }
  return { rows: [...merged.values()], events };
}

/** Adds views of the same team, member and day. The last view is the latest. */
export function mergeViewRows(rows: BackfillRow[]): BackfillRow[] {
  const merged = new Map<string, BackfillRow>();
  for (const row of rows) {
    const key = `${row.teamUid}\u0000${row.memberUid}\u0000${row.day}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...row });
      continue;
    }
    existing.views += row.views;
    if (row.lastViewedAt > existing.lastViewedAt) existing.lastViewedAt = row.lastViewedAt;
  }
  return [...merged.values()];
}

/**
 * Turns the rows of `teamPageViewsQuery(day)` into one row per team and member: keeps the team profile and its
 * subpages, and merges `/teams/<uid>` with `/teams/<uid>/` (views add up, the last view is the latest).
 */
export function aggregateDayRows(day: string, rows: unknown[][]): { rows: BackfillRow[]; events: number } {
  const merged = new Map<string, BackfillRow>();
  let events = 0;
  for (const [path, memberUid, views, rowEvents, lastViewed] of rows) {
    const teamUid = teamUidFromPath(path);
    const viewCount = Math.trunc(Number(views));
    const lastViewedAt = new Date(Number(lastViewed) * 1000);
    if (!teamUid || typeof memberUid !== 'string' || !memberUid) continue;
    if (!(viewCount > 0) || Number.isNaN(lastViewedAt.getTime())) continue;
    events += Math.trunc(Number(rowEvents)) || 0;
    const key = `${teamUid}\u0000${memberUid}`;
    const existing = merged.get(key);
    if (existing) {
      existing.views += viewCount;
      if (lastViewedAt > existing.lastViewedAt) existing.lastViewedAt = lastViewedAt;
    } else {
      merged.set(key, { teamUid, memberUid, day, views: viewCount, lastViewedAt });
    }
  }
  return { rows: [...merged.values()], events };
}

/** Keeps the rows whose team and member pass the same rule as the live endpoint (see `loadEligibleUids`). */
export function keepEligible(rows: BackfillRow[], teamUids: Set<string>, memberUids: Set<string>): BackfillRow[] {
  return rows.filter((row) => teamUids.has(row.teamUid) && memberUids.has(row.memberUid));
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
    INSERT INTO "TeamPageViewDay" ("teamUid", "memberUid", "day", "views", "lastViewedAt")
    VALUES (
      ${row.teamUid},
      ${row.memberUid},
      ${row.day}::date,
      ${row.views}::int,
      ${row.lastViewedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'
    )
    ON CONFLICT ("teamUid", "memberUid", "day")
    DO UPDATE SET
      "views" = GREATEST("TeamPageViewDay"."views", EXCLUDED."views"),
      "lastViewedAt" = GREATEST("TeamPageViewDay"."lastViewedAt", EXCLUDED."lastViewedAt")
  `;
}
