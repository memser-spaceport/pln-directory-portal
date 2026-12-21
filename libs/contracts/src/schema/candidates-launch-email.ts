import { z } from 'zod';

/**
 * LAB-3728: the service route that sends the one-time Candidates launch email.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** The most members one test run may name. */
export const CANDIDATES_LAUNCH_EMAIL_MAX_MEMBER_UIDS = 200;

/** `POST v1/service/candidates-launch-email/run`. An empty body is a dry run over the whole audience. */
export const CandidatesLaunchEmailRunRequestSchema = z
  .object({
    /** Only an explicit `false` sends. `true` or left out: list who would get the email, send and record nothing. */
    dryRun: z.boolean().optional(),
    /** A test run: only these members, and only those of them in the audience. Leave out for the whole audience. */
    memberUids: z.array(z.string().trim().min(1)).min(1).max(CANDIDATES_LAUNCH_EMAIL_MAX_MEMBER_UIDS).optional(),
  })
  // A misspelled key (`memberUid`) is a 400, not a run for everyone.
  .strict();
export type CandidatesLaunchEmailRunRequest = z.infer<typeof CandidatesLaunchEmailRunRequestSchema>;

/** Why a member of the audience gets no email. `already-sent`: they got this email before, in any run. */
export const CandidatesLaunchEmailSkipReasonSchema = z.enum([
  'no-email',
  'opted-out',
  'service-account',
  'already-sent',
]);
export type CandidatesLaunchEmailSkipReason = z.infer<typeof CandidatesLaunchEmailSkipReasonSchema>;

const CandidatesLaunchEmailRecipientSchema = z.object({
  memberUid: z.string(),
  name: z.string(),
  /** The selected teams that qualify them, by name, with why: the team lead mark, a "founder" role title, or both. */
  teams: z.array(
    z.object({
      uid: z.string(),
      name: z.string(),
      reasons: z.array(z.enum(['lead', 'founder'])).min(1),
      /** The role title as stored; null when the role has none. */
      role: z.string().nullable(),
    })
  ),
  /**
   * No current role of theirs on a selected team has the team lead mark: only "founder" in a title they typed themselves
   * qualifies them. Before launch an admin sets the mark on the real founders, on the team in `teams`.
   */
  founderOnly: z.boolean(),
  /** `would-send`: every mode but `send`. */
  status: z.enum(['would-send', 'sent', 'skipped', 'failed']),
  /** Set for `skipped`, and `error` for `failed` (the log has the details). */
  reason: CandidatesLaunchEmailSkipReasonSchema.or(z.literal('error')).nullable(),
});
export type CandidatesLaunchEmailRecipient = z.infer<typeof CandidatesLaunchEmailRecipientSchema>;

export const CandidatesLaunchEmailRunResponseSchema = z.object({
  /**
   * - `dry-run`: `dryRun` was not `false`.
   * - `env-dry-run`: `dryRun` was `false`, but `ACTIVATION_EMAIL_DRY_RUN` is on, so nothing went out.
   * - `preview`: `IS_EMAIL_ENABLED` is off; each email was written to a local file on the server only.
   * - `send`: emails went out.
   *
   * Only `send` sends and records.
   */
  mode: z.enum(['dry-run', 'env-dry-run', 'preview', 'send']),
  /** Members in the audience (with `memberUids`: only those of them in it). Equals the length of `recipients`. */
  audience: z.number().int(),
  /** Recipients with `founderOnly: true`, whatever their status. */
  founderOnly: z.number().int(),
  /** Would get the email in a real run; 0 in mode `send`. */
  wouldSend: z.number().int(),
  sent: z.number().int(),
  skipped: z.record(CandidatesLaunchEmailSkipReasonSchema, z.number().int()),
  failed: z.number().int(),
  /** The sent `memberUids` that are not in the audience; empty for a run over the whole audience. */
  notInAudience: z.array(z.string()),
  /** Everyone in the audience, skipped ones too: `founderOnly` people first, then the rest, by name. No addresses. */
  recipients: z.array(CandidatesLaunchEmailRecipientSchema),
});
export type CandidatesLaunchEmailRunResponse = z.infer<typeof CandidatesLaunchEmailRunResponseSchema>;
