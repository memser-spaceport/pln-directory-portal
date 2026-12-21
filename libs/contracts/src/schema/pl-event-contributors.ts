import { z } from 'zod';

/**
 * `GET /v1/irl/contributors` (LAB-3645): every person and every team with a host, speaker or sponsor mark on an event
 * of any date (past and coming up), for the Event contributors page. The page filters on the client, so the response
 * holds the full lists.
 *
 * A leaf module on purpose: it imports only `zod`.
 */

/** The five regions of the page's Region filter, in the filter's order. */
export const PL_EVENT_CONTRIBUTOR_REGIONS = [
  'Europe',
  'North America',
  'Asia-Pacific',
  'Latin America',
  'Africa & Middle East',
] as const;

export const PLEventContributorRegionSchema = z.enum(PL_EVENT_CONTRIBUTOR_REGIONS);

/** The contributor's last event: the latest one that has started, else the earliest coming up. */
export const PLEventContributorLastEventSchema = z.object({
  uid: z.string(),
  name: z.string(),
  slugURL: z.string(),
  /** ISO date-time. */
  startDate: z.string(),
  /** The gathering's city, as the events list shows it. Null for an event with no gathering. */
  city: z.string().nullable(),
  /** True for a virtual event. */
  online: z.boolean(),
});

/** What a person and a team have in common. */
const contributionFields = {
  /** Distinct events (or gatherings, see the spec) with a host mark. */
  hosted: z.number().int(),
  spoke: z.number().int(),
  sponsored: z.number().int(),
  /** Distinct events (or gatherings) with any mark. */
  events: z.number().int(),
  /**
   * Focus area codes (`FA1`..`FA4`) of those events, sorted, without repeats: an event's FA tags, or when it has none,
   * the codes of its topic tags (LAB-3711).
   */
  focusAreas: z.array(z.string()),
  /** Regions of those events' countries, in `PL_EVENT_CONTRIBUTOR_REGIONS` order. Online events have none. */
  regions: z.array(PLEventContributorRegionSchema),
  lastEvent: PLEventContributorLastEventSchema.nullable(),
};

export const PLEventContributorPersonSchema = z.object({
  uid: z.string(),
  name: z.string(),
  /** Image URL. */
  image: z.string().nullable(),
  /** The role on `team`. */
  role: z.string().nullable(),
  /** The main team, else the first team, among the teams whose profile can be opened. */
  team: z.object({ uid: z.string(), name: z.string() }).nullable(),
  /** The member's location city. */
  city: z.string().nullable(),
  ...contributionFields,
});

export const PLEventContributorTeamSchema = z.object({
  uid: z.string(),
  name: z.string(),
  /** Logo URL. */
  logo: z.string().nullable(),
  /** The part of the team's HQ before the first comma ("Lisbon, Portugal" → "Lisbon"); a one-part HQ as it is. */
  city: z.string().nullable(),
  ...contributionFields,
});

export const ResponsePLEventContributorsSchema = z.object({
  /** The date from which events count. `null`: all time (the only value the API sends). */
  windowStart: z.string().nullable(),
  /** Sorted by `events` (most first), then name. */
  people: z.array(PLEventContributorPersonSchema),
  /** Sorted by `events` (most first), then name. */
  teams: z.array(PLEventContributorTeamSchema),
});

export type PLEventContributorRegion = z.infer<typeof PLEventContributorRegionSchema>;
export type PLEventContributorLastEvent = z.infer<typeof PLEventContributorLastEventSchema>;
export type PLEventContributorPerson = z.infer<typeof PLEventContributorPersonSchema>;
export type PLEventContributorTeam = z.infer<typeof PLEventContributorTeamSchema>;
export type ResponsePLEventContributors = z.infer<typeof ResponsePLEventContributorsSchema>;
