import { z } from 'zod';

/**
 * F2 "Add a deal" (LAB-3598): the service route that runs F2. There is no cron: F2 is a one-off run.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** `POST v1/service/activation-emails/add-deal/run`: run F2 now. No `teamUids`: every team with a product. */
export const AddDealEmailRunRequestSchema = z
  .object({
    teamUids: z.array(z.string().trim().min(1)).min(1).max(20).optional(),
    /** Send and record nothing; return each team's rendered email. */
    renderOnly: z.boolean().optional(),
  })
  // A misspelled key (`teamUid`) is a 400, not a run for every team.
  .strict();
export type AddDealEmailRunRequest = z.infer<typeof AddDealEmailRunRequestSchema>;

/**
 * Why a team's leads do (`ran`) or do not get F2, the first failing check in this order. `unknown-team` also covers an
 * `INACTIVE` team, `not-network-team` is an L0 team, `deal-submitted` has a submission waiting for review.
 */
export const ADD_DEAL_RUN_TEAM_STATUSES = [
  'unknown-team',
  'not-network-team',
  'no-product',
  'deal-listed',
  'deal-submitted',
  'no-leads',
  'ran',
] as const;
export type AddDealRunTeamStatus = typeof ADD_DEAL_RUN_TEAM_STATUSES[number];

export const ADD_DEAL_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'not-sent',
  'rendered',
] as const;

export const AddDealEmailRunResponseSchema = z.object({
  /** `disabled`: `ACTIVATION_F2_ENABLED` is not `true`, so the run only lists who would get F2. */
  mode: z.enum(['render', 'disabled', 'dry-run', 'preview', 'send']),
  teams: z.array(
    z.object({
      teamUid: z.string(),
      teamName: z.string().nullable(),
      status: z.enum(ADD_DEAL_RUN_TEAM_STATUSES),
      /**
       * `reason` of `skipped`: the send-rule reason (`cap`, `opted-out`, ...). `reason` of `not-sent`: `disabled`, or
       * `other-team` when this run already picked another team of the same lead.
       */
      recipients: z.array(
        z.object({
          memberUid: z.string(),
          status: z.enum(ADD_DEAL_RUN_RECIPIENT_STATUSES),
          reason: z.string().optional(),
        })
      ),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
    })
  ),
});
export type AddDealEmailRunResponse = z.infer<typeof AddDealEmailRunResponseSchema>;
