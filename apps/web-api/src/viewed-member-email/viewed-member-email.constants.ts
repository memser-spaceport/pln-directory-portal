/**
 * T2 "Viewed a member" (LAB-3600): the activation email to a member who opened another member from a team page about a
 * month ago and did not come back to them.
 */

/**
 * The view is this many UTC dates before the run's date. The window is 7 dates wide, so with the weekly cron every
 * view date falls into exactly one run.
 */
export const T2_MIN_VIEW_AGE_DAYS = 30;
export const T2_MAX_VIEW_AGE_DAYS = 36;

/**
 * `MemberInteraction` types that are an Office Hours request to the target member: a booking, and a booking that
 * failed because the member's link is broken. "Request time" (no link) is in `TimeRequest`.
 */
export const T2_OFFICE_HOURS_INTERACTION_TYPES: readonly string[] = ['SCHEDULE_MEETING', 'BROKEN_OH_BOOKING_ATTEMPT'];

/** The T2 link carries this, on top of the shared activation parameters. */
export const T2_UTM_CAMPAIGN = 'utm_campaign=t2';

/** The weekly T2 cron runs only while this is `true`. */
export function isT2Enabled(): boolean {
  return process.env.ACTIVATION_T2_ENABLED === 'true';
}

/** Default: Saturday 09:00 UTC, after the other activation emails of the week. */
export const T2_DEFAULT_CRON = '0 9 * * 6';
