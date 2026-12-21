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

/**
 * Topic tags that give an event a focus area, for `GET /v1/irl/contributors` only (LAB-3711). Past events carry topic
 * tags, not FA1-FA4 codes, so without this table most contributors would show no focus areas. An event with at least
 * one FA tag keeps only its FA tags; this table is read only when it has none.
 *
 * Edit the lists below. A tag must equal a keyword as a whole (any case, spaces around it ignored), never a part of
 * it: "ai agents" and "public goods" stay unmapped. Lower case only. Every other tag (crypto, web3, tech, talks &
 * presentation, ...) is left out on purpose: it says nothing about one focus area.
 */
export const EVENT_FOCUS_AREA_TOPICS: Readonly<Record<string, readonly string[]>> = {
  FA1: ['privacy', 'digital identity'],
  FA2: ['governance', 'defi', 'public goods funding', 'capital'],
  FA3: ['ai', 'defai'],
  FA4: ['neurotech'],
};
