/**
 * F1 "Who viewed your team" (LAB-3504): the viewers of a team, the viewers page API and the F1 activation email.
 */

/**
 * Views of the last this many UTC days count, today included. Only the read window: the view rows and the backfill
 * keep their days. `windowDays` in the contract must match (tsc checks it).
 */
export const TEAM_VIEWERS_WINDOW_DAYS = 60;

/** A team's leads get F1 when the team has at least this many viewers. */
export const F1_MIN_VIEWERS = 4;

/** The window in words: "the last 2 weeks" for whole weeks, else "the last N days". */
export function windowPhrase(days: number): string {
  if (days === 1) return 'the last day';
  if (days % 7 !== 0) return `the last ${days} days`;
  const weeks = days / 7;
  return weeks === 1 ? 'the last week' : `the last ${weeks} weeks`;
}

/**
 * The email keeps this wording. It does not follow `TEAM_VIEWERS_WINDOW_DAYS`: the count is 60 days,
 * and the email still says "the last 2 weeks".
 */
export const TEAM_VIEWERS_WINDOW_PHRASE = 'the last 2 weeks';

/** Every F1 link carries these, on top of the shared activation parameters. */
export const F1_UTM_CAMPAIGN = 'utm_campaign=f1';

/** `GET v1/teams/:uid/viewers` and the email's "See who viewed" link exist only while this is `true`. */
export function isTeamViewersPageEnabled(): boolean {
  return process.env.TEAM_VIEWERS_PAGE_ENABLED?.toLowerCase() === 'true';
}

/** The weekly F1 cron runs only while this is `true` in any letter case. */
export function isF1Enabled(): boolean {
  return process.env.ACTIVATION_F1_ENABLED?.toLowerCase() === 'true';
}

/** Default: Monday 09:00 US Eastern. The clock stays 09:00 through daylight saving. */
export const F1_DEFAULT_CRON = '0 9 * * 1';
export const F1_CRON_TIME_ZONE = 'America/New_York';

/** Uids in a raw SQL `IN (...)` and a Prisma `in` per query. */
export const UID_CHUNK = 1000;
