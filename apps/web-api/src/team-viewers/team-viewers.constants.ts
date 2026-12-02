/**
 * F1 "Who viewed your team" (LAB-3504): the viewers of a team, the viewers page API and the F1 activation email.
 */

/** Views of the last this many UTC days count, today included. */
export const TEAM_VIEWERS_WINDOW_DAYS = 30;

/** A team's leads get F1 when the team has at least this many viewers. */
export const F1_MIN_VIEWERS = 3;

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
