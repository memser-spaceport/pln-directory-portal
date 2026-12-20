/**
 * T3 "Viewed a member" (LAB-3626; built as T2 in LAB-3600 and removed in LAB-3605): the activation email to a member who opened another member from a team page about a
 * month ago and did not come back to them.
 */

/**
 * The view is this many UTC dates before the run's date. The window is 7 dates wide, so with the weekly cron every
 * view date falls into exactly one run.
 */
export const T3_MIN_VIEW_AGE_DAYS = 30;
export const T3_MAX_VIEW_AGE_DAYS = 36;

/**
 * `MemberInteraction` types that are an Office Hours request to the target member: a booking, and a booking that
 * failed because the member's link is broken. "Request time" (no link) is in `TimeRequest`.
 */
export const T3_OFFICE_HOURS_INTERACTION_TYPES: readonly string[] = ['SCHEDULE_MEETING', 'BROKEN_OH_BOOKING_ATTEMPT'];

/** The T3 link carries this, on top of the shared activation parameters. */
export const T3_UTM_CAMPAIGN = 'utm_campaign=t3';

/** The weekly T3 cron runs only while this is `true`, in any letter case and spacing: SSM may hold `True`. */
export function isT3Enabled(): boolean {
  return process.env.ACTIVATION_T3_ENABLED?.trim().toLowerCase() === 'true';
}

/**
 * Default: Friday 09:00 UTC, the last activation email of the week (after "update your team" and F1 on Monday, J3 on
 * Tuesday, M1 on Wednesday and T2 "Viewed a team" on Thursday), so the shared 7-day gap skips a member who got another.
 */
export const T3_DEFAULT_CRON = '0 9 * * 5';
