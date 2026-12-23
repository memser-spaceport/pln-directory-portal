import { z } from 'zod';

/**
 * Event calendars (LAB-3664): a member's custom calendar is a named set of All Events filters, and a member follows
 * focus areas, cities and other members' shared calendars.
 *
 * The backend stores and guards the filters. All Events filters in the browser over one cached list, so the frontend
 * runs that same filter over a calendar's filters for its upcoming count and next event date. For notifications the
 * backend evaluates them by the same rules (`pl-event-calendar-match.ts`, LAB-3751).
 *
 * A leaf module on purpose: it imports only `zod`. `@Api` does not validate bodies or queries in this app, so the
 * controller parses them with these schemas (400 before any write).
 */

/** The events portal's focus area codes, in its order (`pl-event-focus-areas.ts`). */
export const PL_EVENT_CALENDAR_FOCUS_CODES = ['FA1', 'FA2', 'FA3', 'FA4'] as const;
export type PLEventCalendarFocusCode = typeof PL_EVENT_CALENDAR_FOCUS_CODES[number];

export const PL_EVENT_CALENDAR_NAME_MAX = 80;
export const PL_EVENT_CALENDAR_DESCRIPTION_MAX = 500;
/** Values per filter list, after repeats are removed. */
export const PL_EVENT_CALENDAR_FILTER_VALUES_MAX = 20;
/** Characters per city, host or topic value. */
export const PL_EVENT_CALENDAR_FILTER_VALUE_MAX = 120;
/** Calendars one member may own. */
export const PL_EVENT_CALENDARS_PER_MEMBER_MAX = 50;
/** Characters in a followed city. */
export const PL_EVENT_CITY_FOLLOW_MAX = 120;
/** Cities one member may follow. */
export const PL_EVENT_CITY_FOLLOWS_PER_MEMBER_MAX = 100;

export const PLEventCalendarVisibilitySchema = z.enum(['PRIVATE', 'MEMBERS', 'LINK']);
export type PLEventCalendarVisibility = z.infer<typeof PLEventCalendarVisibilitySchema>;

export const isPLEventCalendarFocusCode = (value: string): value is PLEventCalendarFocusCode =>
  (PL_EVENT_CALENDAR_FOCUS_CODES as readonly string[]).includes(value);

/**
 * Trimmed values without empty ones and without repeats. All Events matches a filter value ignoring case, so
 * "lisbon" repeats "Lisbon"; the first spelling is kept.
 */
export function uniqueFilterValues(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

const tooManyValues = `at most ${PL_EVENT_CALENDAR_FILTER_VALUES_MAX} values`;

/** A list of free-text values (city, host, topic). A list far over the cap is refused before it is read. */
const textValues = z
  .array(z.string().trim().max(PL_EVENT_CALENDAR_FILTER_VALUE_MAX))
  .max(PL_EVENT_CALENDAR_FILTER_VALUES_MAX * 5)
  .default([])
  .transform(uniqueFilterValues)
  .refine((values) => values.length <= PL_EVENT_CALENDAR_FILTER_VALUES_MAX, tooManyValues);

/** Focus area codes, upper-cased: `fa1` is `FA1`. Anything but FA1..FA4 is refused. */
const focusValues = z
  .array(z.string())
  .max(PL_EVENT_CALENDAR_FILTER_VALUES_MAX * 5)
  .default([])
  .transform((values) => uniqueFilterValues(values.map((value) => value.toUpperCase())))
  .refine((codes) => codes.every(isPLEventCalendarFocusCode), 'expected focus area codes FA1, FA2, FA3 or FA4')
  .refine((codes) => codes.length <= PL_EVENT_CALENDAR_FILTER_VALUES_MAX, tooManyValues);

/** A calendar's filters. Values within one list are OR; lists together are AND, as on All Events. */
export const PLEventCalendarFiltersBodySchema = z
  .object({ focus: focusValues, city: textValues, host: textValues, topic: textValues })
  .strict()
  .refine(
    (f) => f.focus.length + f.city.length + f.host.length + f.topic.length > 0,
    'add at least one focus area, city, host or topic'
  );
export type PLEventCalendarFilters = z.infer<typeof PLEventCalendarFiltersBodySchema>;

const name = z.string().trim().min(1, 'name is required').max(PL_EVENT_CALENDAR_NAME_MAX);
/** An empty description is no description. */
const description = z
  .string()
  .trim()
  .max(PL_EVENT_CALENDAR_DESCRIPTION_MAX)
  .nullable()
  .transform((value) => value || null);

/** `POST /v1/irl/calendars`. */
export const PLEventCalendarCreateBodySchema = z
  .object({
    name,
    description: description.optional().transform((value) => value ?? null),
    filters: PLEventCalendarFiltersBodySchema,
    visibility: PLEventCalendarVisibilitySchema.default('PRIVATE'),
  })
  .strict();
export type PLEventCalendarCreateBody = z.infer<typeof PLEventCalendarCreateBodySchema>;

/** `PATCH /v1/irl/calendars/:uid`: any of the fields; `filters` replaces all four lists; `description: null` clears it. */
export const PLEventCalendarPatchBodySchema = z
  .object({
    name: name.optional(),
    description: description.optional(),
    filters: PLEventCalendarFiltersBodySchema.optional(),
    visibility: PLEventCalendarVisibilitySchema.optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'nothing to change');
export type PLEventCalendarPatchBody = z.infer<typeof PLEventCalendarPatchBodySchema>;

/** What a member can follow here. Teams have their own routes (`/v1/teams/:teamUid/follow`). */
export const PLEventCalendarFollowTypeSchema = z.enum(['FOCUS_AREA', 'CITY', 'EVENT_CALENDAR']);
export type PLEventCalendarFollowType = z.infer<typeof PLEventCalendarFollowTypeSchema>;

/**
 * `POST /v1/irl/calendar-follows` (JSON body) and `DELETE /v1/irl/calendar-follows?type=&value=` (query).
 * FOCUS_AREA: FA1..FA4 (any case). CITY: the city as All Events shows it. EVENT_CALENDAR: the calendar's uid.
 */
export const PLEventCalendarFollowBodySchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('FOCUS_AREA'),
      value: z
        .string()
        .trim()
        .transform((value) => value.toUpperCase())
        .refine(isPLEventCalendarFocusCode, 'expected FA1, FA2, FA3 or FA4'),
    })
    .strict(),
  z
    .object({
      type: z.literal('CITY'),
      value: z.string().trim().min(1, 'city is required').max(PL_EVENT_CITY_FOLLOW_MAX),
    })
    .strict(),
  z
    .object({
      type: z.literal('EVENT_CALENDAR'),
      value: z.string().trim().min(1, 'calendar uid is required').max(64),
    })
    .strict(),
]);
export type PLEventCalendarFollowBody = z.infer<typeof PLEventCalendarFollowBodySchema>;

export const ResponsePLEventCalendarSchema = z.object({
  /**
   * The link id, and the only secret of a LINK calendar: 16 random bytes in base64url (22 characters of `A-Z a-z 0-9
   * - _`), never derived from the name.
   */
  uid: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  filters: z.object({
    focus: z.array(z.string()),
    city: z.array(z.string()),
    host: z.array(z.string()),
    topic: z.array(z.string()),
  }),
  visibility: PLEventCalendarVisibilitySchema,
  /**
   * The owner, or null when the directory does not show them (deleted, or neither approved nor holding
   * `member.profile.visible`), signed in or not.
   */
  owner: z.object({ uid: z.string(), name: z.string(), image: z.string().nullable() }).nullable(),
  /** The signed-in viewer owns it. */
  isOwner: z.boolean(),
  /**
   * The signed-in viewer is subscribed: they follow it, or they own it and have not turned its notices off (LAB-3751).
   * True for the owner of a new calendar. False signed out. Whether the owner is subscribed is told to the owner only.
   */
  isFollowed: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ResponsePLEventCalendar = z.infer<typeof ResponsePLEventCalendarSchema>;

/** `GET /v1/irl/calendars/mine`: the "Your calendars" lists of the signed-in member. */
export const ResponseMyPLEventCalendarsSchema = z.object({
  /** The member's own calendars, newest first. */
  created: z.array(ResponsePLEventCalendarSchema),
  followed: z.object({
    /** Followed focus area codes, in FA order. */
    focusAreas: z.array(z.enum(PL_EVENT_CALENDAR_FOCUS_CODES)),
    /** Followed cities, earliest follow first. */
    cities: z.array(z.string()),
    /** Other members' calendars the member follows that are still shared (MEMBERS or LINK), earliest follow first. */
    calendars: z.array(ResponsePLEventCalendarSchema),
  }),
});
export type ResponseMyPLEventCalendars = z.infer<typeof ResponseMyPLEventCalendarsSchema>;

/** Follow and unfollow answer with the state after the call, like the team follow routes. */
export const ResponsePLEventCalendarFollowSchema = z.object({
  following: z.boolean(),
  type: PLEventCalendarFollowTypeSchema,
  /** The stored value: the code upper-cased, the city as first followed, the calendar uid. */
  value: z.string(),
});
export type ResponsePLEventCalendarFollow = z.infer<typeof ResponsePLEventCalendarFollowSchema>;

/** A city or a host name and the number of visible events that match it. */
export const PLEventFacetSchema = z.object({ name: z.string(), count: z.number() });
export type PLEventFacet = z.infer<typeof PLEventFacetSchema>;

/**
 * `GET /v1/irl/events/facets` (LAB-3712): every city and host name a calendar can filter by, from past, live and
 * upcoming events. Spellings that differ only by case are one entry. Highest count first, then name A to Z. Not paged.
 */
export const ResponsePLEventFacetsSchema = z.object({
  cities: z.array(PLEventFacetSchema),
  hosts: z.array(PLEventFacetSchema),
});
export type ResponsePLEventFacets = z.infer<typeof ResponsePLEventFacetsSchema>;

/**
 * `GET /v1/irl/calendar-notifications` (LAB-3751): which calendar notifications are on, so a page never promises one
 * that is not sent. `email` is never true alone.
 */
export const ResponsePLEventCalendarNotificationsSchema = z.object({ inApp: z.boolean(), email: z.boolean() });
export type ResponsePLEventCalendarNotifications = z.infer<typeof ResponsePLEventCalendarNotificationsSchema>;

export const ResponseDeletePLEventCalendarSchema = z.object({ uid: z.string(), deleted: z.literal(true) });
export type ResponseDeletePLEventCalendar = z.infer<typeof ResponseDeletePLEventCalendarSchema>;
