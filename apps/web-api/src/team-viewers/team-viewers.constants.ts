/**
 * F1 "Who viewed your team" (LAB-3504): the viewers of a team, the viewers page API and the F1 activation email.
 */

/**
 * Views of the last this many UTC days count, today included (LAB-3534 R8: 14, from the view data). Only the read
 * window: the LAB-3507 view rows and backfill keep their days. `windowDays` in the contract must match (tsc checks it).
 */
export const TEAM_VIEWERS_WINDOW_DAYS = 14;

/** A team's leads get F1 when the team has at least this many viewers (LAB-3534 R8). */
export const F1_MIN_VIEWERS = 5;

/** The window in words: "the last 2 weeks" for whole weeks, else "the last N days". */
export function windowPhrase(days: number): string {
  if (days === 1) return 'the last day';
  if (days % 7 !== 0) return `the last ${days} days`;
  const weeks = days / 7;
  return weeks === 1 ? 'the last week' : `the last ${weeks} weeks`;
}

/** The email's window wording, from `TEAM_VIEWERS_WINDOW_DAYS`: "the last 2 weeks". */
export const TEAM_VIEWERS_WINDOW_PHRASE = windowPhrase(TEAM_VIEWERS_WINDOW_DAYS);

/** Every F1 link carries these, on top of the shared activation parameters. */
export const F1_UTM_CAMPAIGN = 'utm_campaign=f1';

/** `GET v1/teams/:uid/viewers` and the email's "See who viewed" link exist only while this is `true`. */
export function isTeamViewersPageEnabled(): boolean {
  return process.env.TEAM_VIEWERS_PAGE_ENABLED === 'true';
}

/** The weekly F1 cron runs only while this is `true`. */
export function isF1Enabled(): boolean {
  return process.env.ACTIVATION_F1_ENABLED === 'true';
}

/** Default: Monday 09:00 UTC. */
export const F1_DEFAULT_CRON = '0 9 * * 1';

/** Uids in a raw SQL `IN (...)` and a Prisma `in` per query. */
export const UID_CHUNK = 1000;
