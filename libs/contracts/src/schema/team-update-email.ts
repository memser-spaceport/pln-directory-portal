import { z } from 'zod';

/**
 * The "update your team" email to team leads (LAB-3606): the service route that runs it.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** `POST v1/service/activation-emails/team-update/run`: run the email for these teams (QA). */
export const TeamUpdateEmailRunRequestSchema = z
  .object({
    teamUids: z.array(z.string().trim().min(1)).min(1).max(20),
    /** Send and record nothing; return each lead's rendered email. */
    renderOnly: z.boolean().optional(),
  })
  // A misspelled key (`renderonly`) is a 400, not a real run.
  .strict();
export type TeamUpdateEmailRunRequest = z.infer<typeof TeamUpdateEmailRunRequestSchema>;

/**
 * The email's rows, in the order it shows them (LAB-3640): `focus-areas` and `deal` only when their rule applies,
 * `events` and `post-news` in every email. There is no Office Hours row.
 */
export const TEAM_UPDATE_ROWS = ['focus-areas', 'deal', 'events', 'post-news'] as const;
export type TeamUpdateRow = typeof TEAM_UPDATE_ROWS[number];

/**
 * Why a team's leads did or did not run, the first that applies. `unknown-team` also covers an `INACTIVE` team;
 * `hidden-team` is an `L0` team, whose page is a 404 for signed-out visitors; `too-few-viewers` means fewer than 2
 * different signed-in members viewed the team (visitors who were not signed in do not count); `no-leads` means no
 * current lead who is approved.
 */
export const TEAM_UPDATE_RUN_TEAM_STATUSES = [
  'unknown-team',
  'hidden-team',
  'too-few-viewers',
  'no-leads',
  'ran',
] as const;

/**
 * `not-approved`: a lead whose membership is not approved (`PENDING`, or no approval row).
 * `not-sent` with the reason `other-team`: this lead's one email of the run was about another team.
 */
export const TEAM_UPDATE_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'not-sent',
  'not-approved',
  'rendered',
] as const;

export const TeamUpdateEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  teams: z.array(
    z.object({
      teamUid: z.string(),
      teamName: z.string().nullable(),
      status: z.enum(TEAM_UPDATE_RUN_TEAM_STATUSES),
      /** F1's count, the one the email shows: signed-in viewers and visitors who were not signed in. */
      viewerCount: z.number().int(),
      /** The different signed-in viewers: the team qualifies with 2 or more. */
      signedInViewerCount: z.number().int(),
      /** Whether the team has 2 or more signed-in viewers (every email has the views block). A hidden (L0) team can be true here and still gets no email. */
      viewsBlock: z.boolean(),
      recipients: z.array(
        z.object({
          memberUid: z.string(),
          status: z.enum(TEAM_UPDATE_RUN_RECIPIENT_STATUSES),
          /** The send-rule skip reason (`cap`, `opted-out`, ...), `other-team` or `error`. */
          reason: z.string().optional(),
          /** The rows of this lead's email: the same for every lead of the team. */
          rows: z.array(z.enum(TEAM_UPDATE_ROWS)),
          /** Only with `renderOnly`. */
          email: z
            .object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() })
            .optional(),
        })
      ),
    })
  ),
});
export type TeamUpdateEmailRunResponse = z.infer<typeof TeamUpdateEmailRunResponseSchema>;
