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
    /** A test run: only these members, and only those of them in the audience get the email. */
    memberUids: z.array(z.string().trim().min(1)).min(1).max(CANDIDATES_LAUNCH_EMAIL_MAX_MEMBER_UIDS).optional(),
    /**
     * Everyone in the audience. A real run has to say so, because a `memberUids` that is left out (or lost in JSON, as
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
 * Why a listed person gets no email.
 * - `job-aspirant`: they have the Job Aspirant policy; also with the lead mark or a title (LAB-3743). Holds for people
 *   named in `memberUids` too. They are not part of the `audience`.
 * - `left-audience`: they were in the audience when the list was read, and not any more when their turn came.
 * - `already-sent`: they got this email before, in any run.
 */
export const CandidatesLaunchEmailSkipReasonSchema = z.enum([
  'no-email',
  'opted-out',
  'service-account',
  'already-sent',
  'job-aspirant',
  'left-audience',
]);
export type CandidatesLaunchEmailSkipReason = z.infer<typeof CandidatesLaunchEmailSkipReasonSchema>;

/**
 * Which "why you get this" sentence the email has (LAB-3738), by the open roles of the teams that qualify the person (the
 * lead mark, or a founder or recruiting title): `one-team`, their only team has an open role; `several-teams`, they have
 * more than one team and at least one has an open role (LAB-3725); `no-open-roles`, none has.
 */
export const CandidatesLaunchEmailVariantSchema = z.enum(['one-team', 'several-teams', 'no-open-roles']);
export type CandidatesLaunchEmailVariant = z.infer<typeof CandidatesLaunchEmailVariantSchema>;

const CandidatesLaunchEmailRecipientSchema = z.object({
  memberUid: z.string(),
  name: z.string(),
  /**
   * The selected teams that qualify them, by name, with why: the team lead mark, a founder title, a recruiting title. Each
   * reason alone is enough. A title is what the member typed, not verified.
   */
  teams: z.array(
    z.object({
      uid: z.string(),
      name: z.string(),
      reasons: z.array(z.enum(['lead', 'founder', 'recruiter'])).min(1),
      /** The role title as stored; null when the role has none. */
      role: z.string().nullable(),
    })
  ),
  /** The email's sentence, for skipped and failed people too. Null for `job-aspirant`: no email. */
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
  /**
   * The people the announcement is for: `recipients` without the `job-aspirant` ones, who are counted in `skipped`.
   * Equals `wouldSend` + `sent` + `failed` + the other `skipped` counts.
   */
  audience: z.number().int(),
  /** Of the `audience`: how many have each reason on any team. A person with two reasons counts in both. */
  reasons: z.object({
    lead: z.number().int(),
    founder: z.number().int(),
    recruiter: z.number().int(),
  }),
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
  /** The sent `memberUids` that are not listed in `recipients`; empty for a run over everyone. */
  notInAudience: z.array(z.string()),
  /** Everyone listed, skipped ones too: `job-aspirant` people first, then the audience, by name. No addresses. */
  recipients: z.array(CandidatesLaunchEmailRecipientSchema),
});
export type CandidatesLaunchEmailRunResponse = z.infer<typeof CandidatesLaunchEmailRunResponseSchema>;
