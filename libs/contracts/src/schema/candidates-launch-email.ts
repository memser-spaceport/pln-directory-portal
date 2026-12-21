import { z } from 'zod';

/**
 * LAB-3728: the service route that sends the one-time Candidates launch email.
 *
 * A leaf module (only `zod`) so Jest can load it. The route is a plain Nest controller method that `safeParse`s and
 * answers 400 itself; there is no ts-rest router for it.
 */

/** The most members one test run may name. */
export const CANDIDATES_LAUNCH_EMAIL_MAX_MEMBER_UIDS = 200;

/** What a real run (`dryRun: false`) without a scope answers with a 400. */
export const CANDIDATES_LAUNCH_EMAIL_SCOPE_MESSAGE =
  'A real run (dryRun: false) needs exactly one of memberUids (a list to send to) or allMembers: true (everyone in the audience)';

/** `POST v1/service/candidates-launch-email/run`. An empty body is a dry run over everyone listed. */
export const CandidatesLaunchEmailRunRequestSchema = z
  .object({
    /** Only an explicit `false` sends. `true` or left out: list who would get the email, send and record nothing. */
    dryRun: z.boolean().optional(),
    /** A test run: only these members, and only those of them with the lead mark get the email. */
    memberUids: z.array(z.string().trim().min(1)).min(1).max(CANDIDATES_LAUNCH_EMAIL_MAX_MEMBER_UIDS).optional(),
    /**
     * Everyone with the lead mark. A real run has to say so, because a `memberUids` that is left out (or lost in JSON, as
     * `undefined` is) would otherwise mean everyone. Not with `memberUids`.
     */
    allMembers: z.literal(true).optional(),
  })
  // A misspelled key (`memberUid`) is a 400, not a run for everyone.
  .strict()
  .superRefine((request, ctx) => {
    if (request.memberUids && request.allMembers) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Send memberUids or allMembers: true, not both' });
    }
    if (request.dryRun === false && !request.memberUids && !request.allMembers) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: CANDIDATES_LAUNCH_EMAIL_SCOPE_MESSAGE });
    }
  });
export type CandidatesLaunchEmailRunRequest = z.infer<typeof CandidatesLaunchEmailRunRequestSchema>;

/**
 * Why a listed person gets no email. `already-sent`: they got this email before, in any run. `not-lead`: no current role of
 * theirs on a selected team has the team lead mark (see `founderOnly`).
 */
export const CandidatesLaunchEmailSkipReasonSchema = z.enum([
  'no-email',
  'opted-out',
  'service-account',
  'already-sent',
  'not-lead',
]);
export type CandidatesLaunchEmailSkipReason = z.infer<typeof CandidatesLaunchEmailSkipReasonSchema>;

/**
 * Which "why you get this" sentence the email has (LAB-3738), by the open roles of the teams the person leads: one team
 * with an open role, several, or none. A team where they only have a founder title does not count.
 */
export const CandidatesLaunchEmailVariantSchema = z.enum(['one-team', 'several-teams', 'no-open-roles']);
export type CandidatesLaunchEmailVariant = z.infer<typeof CandidatesLaunchEmailVariantSchema>;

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
   * brought them into the list. They are never sent to (`skipped`, `not-lead`), also when named in `memberUids`. Before
   * launch an admin sets the mark on the real founders, on the team in `teams`; they are in the next run then.
   */
  founderOnly: z.boolean(),
  /**
   * The email's sentence, for skipped and failed people too. Null for `founderOnly`, who get no email (unless an admin
   * set their lead mark while the run was going: then it is the one they got).
   */
  variant: CandidatesLaunchEmailVariantSchema.nullable(),
  /** `would-send`: every mode but `send`. */
  status: z.enum(['would-send', 'sent', 'skipped', 'failed']),
  /**
   * Set for `skipped`. For `failed`: `error` (SES said no or it never got there; the claim is released and a rerun tries
   * again), or `send-unconfirmed` (SES may have sent it; the claim is kept, so a rerun skips them as `already-sent`).
   */
  reason: CandidatesLaunchEmailSkipReasonSchema.or(z.enum(['error', 'send-unconfirmed'])).nullable(),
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
  /** People with the team lead mark: the ones who get the email. Recipients with `founderOnly: false`. */
  audience: z.number().int(),
  /** Listed people without the lead mark (`founderOnly: true`). Not part of `audience`; none of them gets the email. */
  founderOnly: z.number().int(),
  /** Would get the email in a real run; 0 in mode `send`. */
  wouldSend: z.number().int(),
  sent: z.number().int(),
  skipped: z.record(CandidatesLaunchEmailSkipReasonSchema, z.number().int()),
  /** All failures, `sendUnconfirmed` ones included. */
  failed: z.number().int(),
  /**
   * Of `failed`: SES may have sent the email, and the claim is kept so nobody gets it twice. Check SES for each (the
   * recipient's `memberUid`) before deleting that member's `ActivationEmailSend` row to let a rerun send again.
   */
  sendUnconfirmed: z.number().int(),
  /** How many get each sentence: only `would-send` and `sent` recipients, so they add up to `wouldSend` + `sent`. */
  variants: z.object({
    'one-team': z.number().int(),
    'several-teams': z.number().int(),
    'no-open-roles': z.number().int(),
  }),
  /** The sent `memberUids` that are neither in the audience nor `founderOnly`; empty for a run over everyone. */
  notInAudience: z.array(z.string()),
  /** Everyone listed, skipped ones too: `founderOnly` people first, then the audience, by name. No addresses. */
  recipients: z.array(CandidatesLaunchEmailRecipientSchema),
});
export type CandidatesLaunchEmailRunResponse = z.infer<typeof CandidatesLaunchEmailRunResponseSchema>;
