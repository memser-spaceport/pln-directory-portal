import { z } from 'zod';

/**
 * T2 "Viewed a team" (LAB-3625): the service route that runs T2.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** `POST v1/service/activation-emails/viewed-team/run`: run T2 now (QA) for 1 to 20 viewers. `memberUids` is required (LAB-3624), so a missing body never runs the cron's whole selection. */
export const ViewedTeamEmailRunRequestSchema = z
  .object({
    /** The viewers (the members who would get the email). */
    memberUids: z.array(z.string().trim().min(1)).min(1).max(20),
    /** Send and record nothing; return each rendered email. */
    renderOnly: z.boolean().optional(),
  })
  // A misspelled key (`memberUid`) is a 400, not a run for every member.
  .strict();
export type ViewedTeamEmailRunRequest = z.infer<typeof ViewedTeamEmailRunRequestSchema>;

/**
 * Why a viewer does (`ran`) or does not get T2 about one team, the first failing check in this order. `ran` means the
 * email was handed to `ActivationEmailService.send`, whose own rules (the 7-day gap, opt-out) may still skip it.
 */
export const VIEWED_TEAM_RUN_STATUSES = [
  /** No such member, or deleted. */
  'unknown-member',
  'rejected',
  'not-approved',
  /** The viewer holds the PL Infra policy. */
  'pl-infra',
  /** The viewer has no current role on a PL Portfolio team, so the team page shows them no "Request an intro". */
  'cannot-request-intro',
  /** A requested member who opened no live, public team's page on 2 or more UTC dates in the window. */
  'no-view',
  /** The viewer has a current role on that team. */
  'team-member',
  /** The viewer asked for an intro to that team, at any time. */
  'requested-intro',
  /** The viewer opened that team's page on today's UTC date or the 6 before it. */
  'viewed-recently',
  /** T2 about that team already went to the viewer. */
  'already-sent',
  /** This run mails the viewer about another team they viewed on more days, or more recently: one T2 per viewer and run. */
  'not-picked',
  'ran',
] as const;
export type ViewedTeamRunStatus = typeof VIEWED_TEAM_RUN_STATUSES[number];

export const VIEWED_TEAM_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'rendered',
] as const;

export const ViewedTeamEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  /** One entry per viewer and team; one entry with a null `view` for a requested member with no such views. */
  members: z.array(
    z.object({
      /** The viewer. */
      memberUid: z.string(),
      memberName: z.string().nullable(),
      status: z.enum(VIEWED_TEAM_RUN_STATUSES),
      view: z
        .object({
          teamUid: z.string(),
          teamName: z.string(),
          /** Different UTC dates in the window with a view of the team's page. */
          viewDays: z.number().int(),
          /** The last view in the window, ISO 8601. */
          lastViewedAt: z.string(),
        })
        .nullable(),
      /** Null when nothing was sent or rendered. `reason` is the send-rule skip reason (`cap`, `opted-out`, ...). */
      recipient: z
        .object({ status: z.enum(VIEWED_TEAM_RUN_RECIPIENT_STATUSES), reason: z.string().optional() })
        .nullable(),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
    })
  ),
});
export type ViewedTeamEmailRunResponse = z.infer<typeof ViewedTeamEmailRunResponseSchema>;
