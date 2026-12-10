import { z } from 'zod';

/**
 * F3 "Add events you're going to" (LAB-3599): the service route that runs it.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** `POST v1/service/activation-emails/team-events/run`: run F3 for these teams (QA). */
export const TeamEventsEmailRunRequestSchema = z
  .object({
    teamUids: z.array(z.string().trim().min(1)).min(1).max(20),
    /** Send and record nothing; return each team's rendered email. */
    renderOnly: z.boolean().optional(),
  })
  // A misspelled key (`renderonly`) is a 400, not a real run.
  .strict();
export type TeamEventsEmailRunRequest = z.infer<typeof TeamEventsEmailRunRequestSchema>;

/**
 * Why a team's leads did or did not run, the first that applies. `unknown-team` also covers an `INACTIVE` team;
 * `team-not-public` is a team whose profile a logged-out visitor can't open (access level `L0`).
 */
export const TEAM_EVENTS_RUN_TEAM_STATUSES = [
  'unknown-team',
  'no-matching-events',
  'team-not-public',
  'lists-events',
  'no-leads',
  'ran',
] as const;
export const TEAM_EVENTS_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'not-sent',
  'rendered',
] as const;

export const TeamEventsEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  teams: z.array(
    z.object({
      teamUid: z.string(),
      teamName: z.string().nullable(),
      status: z.enum(TEAM_EVENTS_RUN_TEAM_STATUSES),
      /** Every matching event, best first. The email names the first one and shows the first three. */
      events: z.array(
        z.object({
          uid: z.string(),
          name: z.string(),
          /** ISO 8601. */
          startDate: z.string(),
          matchedBy: z.enum(['city', 'focus-area']),
        })
      ),
      recipients: z.array(
        z.object({
          memberUid: z.string(),
          status: z.enum(TEAM_EVENTS_RUN_RECIPIENT_STATUSES),
          reason: z.string().optional(),
        })
      ),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
    })
  ),
});
export type TeamEventsEmailRunResponse = z.infer<typeof TeamEventsEmailRunResponseSchema>;
