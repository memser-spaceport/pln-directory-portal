/**
 * J3 "New roles for you" (LAB-3505): the Job Aspirant activation email. Send delay and cohort size wait on LAB-3489,
 * so they are code constants here, not env vars.
 */

/** A Job Aspirant gets J3 only when not seen for this many days (the copy says "Last month"). */
export const J3_INACTIVE_DAYS = 30;

/** Saved roles, marked interest and applications of the last this many days are the J3 signals. */
export const J3_SIGNAL_DAYS = 90;

/** Role cards in the email: the newest matching roles. */
export const J3_MAX_CARDS = 3;

/** A card gets the "New" badge when its role was published at most this many days ago. */
export const J3_NEW_BADGE_DAYS = 7;

/** Role categories named in "Last month you looked at {topics} roles." */
export const J3_MAX_TOPICS = 2;

/** Every J3 link carries this, on top of the shared activation parameters. */
export const J3_UTM_CAMPAIGN = 'utm_campaign=j3';

/** The weekly J3 cron runs only while this is `true`. */
export function isJ3Enabled(): boolean {
  return process.env.ACTIVATION_J3_ENABLED === 'true';
}

/** Default: Tuesday 09:00 UTC, the day after F1. */
export const J3_DEFAULT_CRON = '0 9 * * 2';

/** Members read per query in a cron run. */
export const J3_MEMBER_BATCH = 200;
