import { z } from 'zod';

/**
 * F4 "Set up Office Hours" (LAB-3596): the service route that runs F4.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** `POST v1/service/activation-emails/office-hours/run`: run F4 now (QA). No `memberUids`: the cron's own selection. */
export const OfficeHoursEmailRunRequestSchema = z
  .object({
    memberUids: z.array(z.string().trim().min(1)).min(1).max(20).optional(),
    /** Send and record nothing; return each member's rendered email. */
    renderOnly: z.boolean().optional(),
  })
  // A misspelled key (`memberUid`) is a 400, not a run for every member.
  .strict();
export type OfficeHoursEmailRunRequest = z.infer<typeof OfficeHoursEmailRunRequestSchema>;

/**
 * Why a member does (`ran`) or does not get F4, the first failing check in this order. `ran` means the member was
 * sent to `ActivationEmailService.send`, whose own rules (cap, opt-out) may still skip it.
 */
export const OFFICE_HOURS_RUN_MEMBER_STATUSES = [
  'unknown-member',
  'rejected',
  'not-team-lead',
  'has-office-hours',
  'too-few-viewers',
  'no-office-hours-access',
  'ran',
] as const;
export type OfficeHoursRunMemberStatus = typeof OFFICE_HOURS_RUN_MEMBER_STATUSES[number];

export const OFFICE_HOURS_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'rendered',
] as const;

export const OfficeHoursEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  members: z.array(
    z.object({
      memberUid: z.string(),
      memberName: z.string().nullable(),
      status: z.enum(OFFICE_HOURS_RUN_MEMBER_STATUSES),
      /** Different signed-in members who viewed the profile in the last 30 UTC days: the email's {N}. */
      viewerCount: z.number().int(),
      /** Null when nothing was sent or rendered. `reason` is the send-rule skip reason (`cap`, `opted-out`, ...). */
      recipient: z
        .object({ status: z.enum(OFFICE_HOURS_RUN_RECIPIENT_STATUSES), reason: z.string().optional() })
        .nullable(),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
    })
  ),
});
export type OfficeHoursEmailRunResponse = z.infer<typeof OfficeHoursEmailRunResponseSchema>;
