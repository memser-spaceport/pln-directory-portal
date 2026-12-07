/**
 * M1 "Who viewed your profile" (LAB-3547): the viewers of a member profile, the viewers page API and the M1
 * activation email. The member version of F1 (`team-viewers`).
 */

/**
 * Views of the last this many UTC days count, today included ("this month" in the email). Only the read window: the
 * `MemberProfileViewDay` rows (LAB-3546) keep their days. `windowDays` in the contract must match (tsc checks it).
 */
export const MEMBER_VIEWERS_WINDOW_DAYS = 30;

/** A member gets M1 when their profile has at least this many distinct viewers in the window. */
export const M1_MIN_VIEWERS = 3;

/** Every M1 link carries this, on top of the shared activation parameters. */
export const M1_UTM_CAMPAIGN = 'utm_campaign=m1';

/** `GET v1/members/:uid/viewers` exists, and M1 is sent, only while this is `true` (the email's button opens it). */
export function isMemberViewersPageEnabled(): boolean {
  return process.env.MEMBER_VIEWERS_PAGE_ENABLED === 'true';
}

/** The weekly M1 cron runs only while this is `true`. */
export function isM1Enabled(): boolean {
  return process.env.ACTIVATION_M1_ENABLED === 'true';
}

/** Default: Wednesday 09:00 UTC, after F1 (Monday 09:00 US Eastern) and J3 (Tuesday 09:00 UTC). */
export const M1_DEFAULT_CRON = '0 9 * * 3';
