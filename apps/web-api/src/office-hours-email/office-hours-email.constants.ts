/**
 * F4 "Set up Office Hours" (LAB-3596): the activation email to team leads with no Office Hours whose profile gets
 * views. The viewers are M1's signed-in viewers (`MemberViewersService.viewerRows`, `MEMBER_VIEWERS_WINDOW_DAYS`).
 */

/** A team lead gets F4 with at least this many different signed-in viewers in the window. Visitors never count. */
export const F4_MIN_VIEWERS = 2;

/** The F4 link carries this, on top of the shared activation parameters. */
export const F4_UTM_CAMPAIGN = 'utm_campaign=f4';

/** The weekly F4 cron runs only while this is `true`. */
export function isF4Enabled(): boolean {
  return process.env.ACTIVATION_F4_ENABLED === 'true';
}

/** Default: Thursday 09:00 UTC, after F1 (Monday), J3 (Tuesday) and M1 (Wednesday). */
export const F4_DEFAULT_CRON = '0 9 * * 4';
