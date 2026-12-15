import { z } from 'zod';

/**
 * T3 "Viewed a member" (LAB-3626): the service route that runs T3.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** `POST v1/service/activation-emails/viewed-member/run`: run T3 now (QA) for 1 to 20 viewers. `memberUids` is required (LAB-3624), so a missing body never runs the cron's whole selection. */
export const ViewedMemberEmailRunRequestSchema = z
  .object({
    /** The viewers (the members who would get the email), not the members they viewed. */
    memberUids: z.array(z.string().trim().min(1)).min(1).max(20),
    /** Send and record nothing; return each rendered email. */
    renderOnly: z.boolean().optional(),
  })
  // A misspelled key (`memberUid`) is a 400, not a run for every member.
  .strict();
export type ViewedMemberEmailRunRequest = z.infer<typeof ViewedMemberEmailRunRequestSchema>;

/**
 * Why a viewer does (`ran`) or does not get T3 about one viewed member, the first failing check in this order. `ran`
 * means the email was handed to `ActivationEmailService.send`, whose own rules (cap, opt-out) may still skip it.
 */
export const VIEWED_MEMBER_RUN_STATUSES = [
  'unknown-member',
  'rejected',
  'not-approved',
  /** A requested member who opened no member of a team on the day they opened that team, in the window. */
  'no-view',
  /** The viewed member is deleted, rejected or not shown in the directory. */
  'viewed-member-hidden',
  'same-team',
  'viewed-again',
  'requested-office-hours',
  'requested-intro',
  'already-sent',
  /** The viewed member has no Office Hours (`officeHours` is blank): T3 only offers booking them. */
  'no-office-hours',
  /** The viewer lacks the effective `oh.demand.read` permission (or the lookup failed), so cannot book Office Hours. */
  'cannot-book',
  /** This run mails the viewer about another member they viewed more recently: one T3 per viewer and run. */
  'not-picked',
  'ran',
] as const;
export type ViewedMemberRunStatus = typeof VIEWED_MEMBER_RUN_STATUSES[number];

export const VIEWED_MEMBER_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'rendered',
] as const;

export const ViewedMemberEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  /** One entry per viewer and viewed member; one entry with a null `view` for a requested member with no such view. */
  members: z.array(
    z.object({
      /** The viewer. */
      memberUid: z.string(),
      memberName: z.string().nullable(),
      status: z.enum(VIEWED_MEMBER_RUN_STATUSES),
      view: z
        .object({
          memberUid: z.string(),
          memberName: z.string().nullable(),
          /** The team whose page the viewer opened the same UTC day: the email's {team}. */
          teamUid: z.string(),
          teamName: z.string(),
          /** The UTC day of the view, `YYYY-MM-DD`. */
          day: z.string(),
        })
        .nullable(),
      /** The email's button, always "Book office hours". Null when no email was built. */
      action: z.enum(['book-office-hours']).nullable(),
      /** Null when nothing was sent or rendered. `reason` is the send-rule skip reason (`cap`, `opted-out`, ...). */
      recipient: z
        .object({ status: z.enum(VIEWED_MEMBER_RUN_RECIPIENT_STATUSES), reason: z.string().optional() })
        .nullable(),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
    })
  ),
});
export type ViewedMemberEmailRunResponse = z.infer<typeof ViewedMemberEmailRunResponseSchema>;
