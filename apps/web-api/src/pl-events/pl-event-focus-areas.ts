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
