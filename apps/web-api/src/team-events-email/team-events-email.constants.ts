/**
 * The "Add events you're going to" rule F3 (LAB-3599): a team that lists no upcoming event, when a network event is about
 * to start in the team's city or in one of its focus areas. An item rule, not an email (LAB-3605).
 */

/** An event counts when it starts within this many days from now. */
export const F3_EVENT_WINDOW_DAYS = 30;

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
