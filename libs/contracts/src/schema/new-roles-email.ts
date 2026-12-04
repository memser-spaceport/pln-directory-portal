import { z } from 'zod';

/**
 * J3 "New roles for you" (LAB-3505): the service route that runs J3.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** `POST v1/service/activation-emails/new-roles/run`: run J3 now (QA). No `memberUids`: the cron's own selection. */
export const NewRolesEmailRunRequestSchema = z.object({
  memberUids: z.array(z.string().trim().min(1)).min(1).max(20).optional(),
  /** Send and record nothing; return each member's rendered email. */
  renderOnly: z.boolean().optional(),
});
export type NewRolesEmailRunRequest = z.infer<typeof NewRolesEmailRunRequestSchema>;

/**
 * Why a member does (`ran`) or does not get J3, the first failing check in this order. `ran` means the member was
 * sent to `ActivationEmailService.send`, whose own rules (cap, profile-update pause, opt-out) may still skip it.
 */
export const NEW_ROLES_RUN_MEMBER_STATUSES = [
  'unknown-member',
  'rejected',
  'not-job-aspirant',
  'has-job-alert',
  'seen-recently',
  'no-signals',
  'no-new-roles',
  'ran',
] as const;
export type NewRolesRunMemberStatus = typeof NEW_ROLES_RUN_MEMBER_STATUSES[number];

export const NEW_ROLES_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'rendered',
] as const;

export const NewRolesEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  members: z.array(
    z.object({
      memberUid: z.string(),
      memberName: z.string().nullable(),
      status: z.enum(NEW_ROLES_RUN_MEMBER_STATUSES),
      /** Saved roles, marked interest and applications of the last 90 days. */
      signalCount: z.number().int(),
      /** At most 2 role categories of the signal roles, most frequent first. */
      topics: z.array(z.string()),
      /** All matching roles published since the member's last visit: the email's {N}. */
      roleCount: z.number().int(),
      /** The roles on the cards (at most 3, newest first). */
      shownRoles: z.array(
        z.object({
          uid: z.string(),
          roleTitle: z.string(),
          teamName: z.string(),
          /** ISO 8601. */
          publishedAt: z.string(),
          isNew: z.boolean(),
        })
      ),
      /** Null when nothing was sent or rendered for the member. */
      recipient: z
        .object({ status: z.enum(NEW_ROLES_RUN_RECIPIENT_STATUSES), reason: z.string().optional() })
        .nullable(),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
      /**
       * `renderOnly` only, for each member found (LAB-3535): the location filter. It applies when at least 2 distinct
       * signal roles with a place share one; `locations` are those shared places, normalized. `matchesBefore` and
       * `matchesAfter` count the matching roles without and with it (`matchesAfter` is `roleCount`).
       */
      locationFilter: z
        .object({
          applied: z.boolean(),
          locations: z.array(z.string()),
          locatedSignalRoleCount: z.number().int(),
          matchesBefore: z.number().int(),
          matchesAfter: z.number().int(),
        })
        .optional(),
    })
  ),
});
export type NewRolesEmailRunResponse = z.infer<typeof NewRolesEmailRunResponseSchema>;
