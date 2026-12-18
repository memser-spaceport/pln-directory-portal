/**
 * M1 "Who viewed your profile" (LAB-3547): the viewers of a member profile, the viewers page API and the M1
 * activation email. The member version of F1 (`team-viewers`).
 */

/**
 * Views of the last this many UTC days count, today included ("this month" in the email). Only the read window: the
 * `MemberProfileViewDay` rows (LAB-3546) keep their days. `windowDays` in the contract must match (tsc checks it).
 */
export const MEMBER_VIEWERS_WINDOW_DAYS = 30;

/**
 * A member gets M1 with at least this many viewers in the window. At 1, one signed-in viewer is enough.
 * Visitors who were not signed in still show in the count. They do not qualify a member on their own.
 */
export const M1_MIN_VIEWERS = 1;

/**
 * Abuse guard (LAB-3555): visitors who were not signed in are cheap to fake (any new cookie id is a new visitor), so
 * M1 needs at least this many signed-in viewers. They count toward `M1_MIN_VIEWERS` only up to
 * `M1_MAX_VISITORS_TOWARD_MIN`. With both minimums at 1, that cap does not raise the bar. The email and the page
 * still show the true counts.
 */
export const M1_MIN_SIGNED_IN_VIEWERS = 1;
export const M1_MAX_VISITORS_TOWARD_MIN = 2;

/**
 * M1 goes only to approved members (LAB-3565 R1): a `memberApproval` in one of these states. `PENDING` and members
 * with no approval row get status `not-approved`; `REJECTED` keeps `rejected`.
 */
export const M1_APPROVED_STATES: readonly string[] = ['APPROVED', 'VERIFIED'];

/** Every M1 link carries this, on top of the shared activation parameters. */
export const M1_UTM_CAMPAIGN = 'utm_campaign=m1';

/**
 * `GET v1/members/:uid/viewers` exists, and M1 can be sent, unless `MEMBER_VIEWERS_PAGE_ENABLED` is `false` in any letter
 * case (on by default; the email's button opens the page).
 */
export function isMemberViewersPageEnabled(): boolean {
  return process.env.MEMBER_VIEWERS_PAGE_ENABLED?.toLowerCase() !== 'false';
}

/** The weekly M1 cron runs only while this is `true`, in any letter case and spacing: SSM may hold `True`. */
export function isM1Enabled(): boolean {
  return process.env.ACTIVATION_M1_ENABLED?.trim().toLowerCase() === 'true';
}

/** Default: Wednesday 09:00 UTC, after F1 (Monday 09:00 US Eastern) and J3 (Tuesday 09:00 UTC). */
export const M1_DEFAULT_CRON = '0 9 * * 3';
