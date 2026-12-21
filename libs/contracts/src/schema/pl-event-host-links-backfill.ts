import { z } from 'zod';

/**
 * LAB-3681: the one-off service route that gives events approved before LAB-3638 their host links and "going" rows.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** The most event uids one request may name, and the most changed events the response lists. */
export const HOST_LINKS_BACKFILL_MAX_EVENT_UIDS = 200;
export const HOST_LINKS_BACKFILL_MAX_LISTED_EVENTS = 200;

/** `POST v1/service/irl/events/host-links/backfill`. An empty body is a dry run over every event in scope. */
export const HostLinksBackfillRequestSchema = z
  .object({
    /** `true` by default: count what a write would change, and write nothing. */
    dryRun: z.boolean().optional(),
    /** Only these events, if they are in scope. Leave out for every event in scope. */
    eventUids: z.array(z.string().trim().min(1)).min(1).max(HOST_LINKS_BACKFILL_MAX_EVENT_UIDS).optional(),
  })
  // A misspelled key (`dryrun`) is a 400, not a write run.
  .strict();
export type HostLinksBackfillRequest = z.infer<typeof HostLinksBackfillRequestSchema>;

const HostLinksBackfillCountsSchema = z.object({
  /** `fromHostName` links to members created. */
  linksAdded: z.number().int(),
  /** `fromHostName` links deleted (their name no longer matches). */
  linksRemoved: z.number().int(),
  /** Guest ("going") rows created. */
  guestRowsAdded: z.number().int(),
  /** Guest rows deleted (with a removed link). */
  guestRowsRemoved: z.number().int(),
  /** Guest rows kept whose role flags, link or gathering changed (e.g. a member's own row of a named host). */
  guestRowsUpdated: z.number().int(),
});
export type HostLinksBackfillCounts = z.infer<typeof HostLinksBackfillCountsSchema>;

export const HostLinksBackfillResponseSchema = z.object({
  mode: z.enum(['dry-run', 'write']),
  /** Events in scope: approved, not deleted, with a gathering, not ended (and in `eventUids` when sent). */
  scanned: z.number().int(),
  /** Events with at least one change. */
  changedEvents: z.number().int(),
  totals: HostLinksBackfillCountsSchema,
  /** The changed events, at most `HOST_LINKS_BACKFILL_MAX_LISTED_EVENTS`; `totals` counts all of them. */
  events: z.array(HostLinksBackfillCountsSchema.extend({ uid: z.string(), name: z.string() })),
  /** Events that failed; the run went on with the next one. */
  errors: z.array(z.object({ uid: z.string(), error: z.string() })),
});
export type HostLinksBackfillResponse = z.infer<typeof HostLinksBackfillResponseSchema>;
