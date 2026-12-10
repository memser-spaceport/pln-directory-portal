/**
 * F3 "Add events you're going to" (LAB-3599): the activation email to the leads of a team that lists no upcoming event,
 * when a network event is about to start in the team's city or in one of its focus areas.
 */

/** An event counts when it starts within this many days from now. */
export const F3_EVENT_WINDOW_DAYS = 30;

/** Event cards in the email: the number the Figma frame (13465:3598) draws; "See all upcoming events" has the rest. */
export const F3_MAX_CARDS = 3;

/** Every F3 link carries this, on top of the shared activation parameters. */
export const F3_UTM_CAMPAIGN = 'utm_campaign=f3';

/** The weekly F3 cron runs only while this is `true` in any letter case. */
export function isF3Enabled(): boolean {
  return process.env.ACTIVATION_F3_ENABLED?.toLowerCase() === 'true';
}

/** Default: Friday 09:00 UTC, after F1 (Monday 09:00 US Eastern), J3 (Tuesday) and M1 (Wednesday). */
export const F3_DEFAULT_CRON = '0 9 * * 5';

/**
 * The events portal tags an event with a focus area's code and shows its name. The frontend keeps the same four in
 * `services/events/focus-areas.ts` (LAB-3404). The names are titles of top-level `FocusArea` rows.
 */
export const EVENT_FOCUS_AREA_NAMES: Readonly<Record<string, string>> = {
  FA1: 'Digital Human Rights',
  FA2: 'Economies & Governance',
  FA3: 'AI & Robotics',
  FA4: 'Neurotech',
};
