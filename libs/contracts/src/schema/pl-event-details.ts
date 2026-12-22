import { z } from 'zod';

/**
 * The details of one IRL event as the PL events service describes it: tags,
 * access, format, host, co-hosts, sponsors, agenda and the location link. Stored on
 * `PLEvent.additionalInfo.details` by both event sync paths (LAB-3214).
 *
 * **A leaf module on purpose.** It imports only `zod`, so jest specs can import
 * it without pulling `nestjs-zod/z` (ESM) in through the schema barrel. Same
 * reason as `job-search-status.ts`. `pl-event.ts` re-exports it.
 *
 * The events service sends tags as plain strings; it has no tag colours (the PL
 * events app derives them on the client). `color` is kept for a source that
 * does send one and is otherwise `null`.
 */
export const PLEventDetailsPartySchema = z.object({
  name: z.string(),
  logo: z.string().nullable(),
});

export const PLEventDetailsTagSchema = z.object({
  name: z.string(),
  color: z.string().nullable(),
});

export const PLEventDetailsAgendaSchema = z
  .object({
    sessions: z.array(z.unknown()),
  })
  .passthrough();

/**
 * True only for an absolute `http:` or `https:` URL. The events service checks
 * `location_url` with a loose regex, so the sync checks it again: any other
 * scheme (for example `javascript:`) must never reach a link on the page.
 */
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** True only for a time zone name the runtime knows, for example `America/Chicago`. */
export function isTimeZoneName(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const PLEventDetailsSchema = z.object({
  tags: z.array(PLEventDetailsTagSchema),
  accessType: z.string().nullable(),
  accessOption: z.string().nullable(),
  format: z.string().nullable(),
  host: PLEventDetailsPartySchema.nullable(),
  coHosts: z.array(PLEventDetailsPartySchema),
  sponsors: z.array(PLEventDetailsPartySchema),
  agenda: PLEventDetailsAgendaSchema.nullable(),
  /**
   * LAB-3332: the venue's map link, the events service's `location_url`. An
   * `http` or `https` URL, or null. Optional because details stored before
   * LAB-3332 do not have it; reads always return it (null when absent).
   */
  locationUrl: z.string().refine(isHttpUrl, 'expected an http or https URL').nullable().optional(),
  /** Addresses by platform, for example `{ twitter: ['https://x.com/pl'] }`. Null when the event has none. */
  contactInfos: z.record(z.array(z.string())).nullable().optional(),
  /** How to find the venue. Null when the event has none. */
  locationInstructions: z.string().nullable().optional(),
  /**
   * LAB-3403: the event's own time zone (IANA name), or null. Optional because details stored before LAB-3403 do not
   * have it; reads always return it (null when absent).
   */
  timezone: z.string().refine(isTimeZoneName, 'expected an IANA time zone').nullable().optional(),
});

/**
 * LAB-3637: the directory member or team a host or co-host name matches, or null. Read only: worked out on every read
 * (`pl-event-host-match.ts`), never stored. A name matches when it equals the name of exactly one visible member or
 * team after trimming, ignoring case. A saved link (LAB-3655), then an email match stored on save (LAB-3755), come
 * before the name; a name match of the other kind (team or member) comes before the email match. `image` is the
 * member's photo or the team's logo URL, or null when they have none.
 * The frontend builds the link from `kind` and `uid` (`/members/<uid>`, `/teams/<uid>`).
 */
export const PLEventHostMatchSchema = z
  .object({
    kind: z.enum(['member', 'team']),
    uid: z.string(),
    image: z.string().nullable(),
  })
  .nullable();

/**
 * LAB-3655: the member or team a host or co-host was picked as from the submit form's suggestions. The write body sends
 * it, and the event read returns the saved one. Stored privately with the name it was saved for, never in the details.
 */
export const PLEventHostLinkSchema = z.object({
  kind: z.enum(['member', 'team']),
  uid: z.string(),
});

/**
 * A host or co-host as the event read returns it: the stored party, its directory match, and its saved link
 * (LAB-3655): `{ kind, uid }` only while that member or team is visible, else null, so no hidden uid is returned.
 */
export const PLEventReadPartySchema = PLEventDetailsPartySchema.extend({
  match: PLEventHostMatchSchema,
  link: PLEventHostLinkSchema.nullable(),
});

/**
 * `details` as `GET /v1/irl/events/:uid` returns it. `PLEventDetailsSchema` is also the stored shape, so `match` lives
 * only here. `sponsors` get no match.
 */
export const PLEventReadDetailsSchema = PLEventDetailsSchema.extend({
  host: PLEventReadPartySchema.nullable(),
  coHosts: z.array(PLEventReadPartySchema),
});

export type PLEventDetailsParty = z.infer<typeof PLEventDetailsPartySchema>;
export type PLEventDetailsTag = z.infer<typeof PLEventDetailsTagSchema>;
export type PLEventDetailsAgenda = z.infer<typeof PLEventDetailsAgendaSchema>;
export type PLEventDetails = z.infer<typeof PLEventDetailsSchema>;
export type PLEventHostMatch = z.infer<typeof PLEventHostMatchSchema>;
export type PLEventHostLink = z.infer<typeof PLEventHostLinkSchema>;
export type PLEventReadDetails = z.infer<typeof PLEventReadDetailsSchema>;

/** What an event that was never synced with details (or sent none) reads as. */
export function emptyPLEventDetails(): PLEventDetails {
  return {
    tags: [],
    accessType: null,
    accessOption: null,
    format: null,
    host: null,
    coHosts: [],
    sponsors: [],
    agenda: null,
    locationUrl: null,
    contactInfos: null,
    locationInstructions: null,
    timezone: null,
  };
}

/** Body of the internal `POST /v1/irl/events/sync`. Unknown keys are ignored. */
export const SyncPLEventsBodySchema = z.object({
  selectedEventUids: z.array(z.string()).optional(),
  detailsOnly: z.boolean().optional(),
  /** Cutover only: bring the events service's waiting events and drafts over (`importNonApprovedEvents`). */
  nonApproved: z.boolean().optional(),
});

export type SyncPLEventsBody = z.infer<typeof SyncPLEventsBodySchema>;
