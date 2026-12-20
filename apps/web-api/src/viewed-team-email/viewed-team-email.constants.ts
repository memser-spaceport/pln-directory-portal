/**
 * T2 "Viewed a team" (LAB-3625, parent LAB-3624): the activation email to a member who opened the same team's page on
 * several days last month, did not ask for an intro and has not been back to it this week.
 */

/** View days are read from this many UTC dates before the run's date. */
export const T2_VIEW_WINDOW_DAYS = 30;

/** The member opened the team's page on at least this many different UTC dates in the window. */
export const T2_MIN_VIEW_DAYS = 2;

/**
 * No view of the team on today's UTC date or the 6 before it, so the email does not arrive while they are still looking
 * (counted in UTC dates, as the 7-day gap).
 */
export const T2_QUIET_DAYS = 7;

/** The T2 link carries this, on top of the shared activation parameters. */
export const T2_UTM_CAMPAIGN = 'utm_campaign=t2';

/** The weekly T2 cron runs only while this is `true`, in any letter case and spacing: SSM may hold `True`. */
export function isT2Enabled(): boolean {
  return process.env.ACTIVATION_T2_ENABLED?.trim().toLowerCase() === 'true';
}

/** Default: Thursday 09:00 UTC, after F1 or "update your team" (Mon), J3 (Tue) and M1 (Wed). */
export const T2_DEFAULT_CRON = '0 9 * * 4';
