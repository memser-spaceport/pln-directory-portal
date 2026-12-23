import { z } from 'zod';
import { MemberCvImportStatusSchema } from './member-cv-import';

export const CV_REPARSE_DEFAULT_BATCH = 3;
export const CV_REPARSE_MAX_BATCH = 5;
export const CV_REPARSE_MAX_MEMBER_UIDS = 200;

/** LAB-3784. A dry run unless `dryRun` is `false`, and then the body names its scope. */
export const CvReparseRequestSchema = z
  .object({
    dryRun: z.boolean().default(true),
    memberUids: z
      .union([z.literal('all'), z.array(z.string().trim().min(1)).min(1).max(CV_REPARSE_MAX_MEMBER_UIDS)])
      .optional(),
    batchSize: z.number().int().min(1).max(CV_REPARSE_MAX_BATCH).default(CV_REPARSE_DEFAULT_BATCH),
    /**
     * Also reads the listed CVs that an earlier run took, such as one that a restart cut off. Send it in the first request
     * only: a later one would free CVs that were really read.
     */
    retryClaimed: z.boolean().default(false),
  })
  .strict()
  .refine((body) => body.dryRun || body.memberUids !== undefined, {
    message: 'A real run needs memberUids: a list of member uids, or "all"',
  })
  .refine((body) => !body.retryClaimed || (!body.dryRun && Array.isArray(body.memberUids)), {
    message: 'retryClaimed needs dryRun false and a list of member uids, not "all"',
  });

/**
 * The status after the re-read, or why there is none. `TRY_AGAIN`: an API or storage error, or no time for a
 * second read; the old status stays and a later call reads the CV again. `CHANGED_BY_MEMBER`: replaced or removed during the re-read, whose result is dropped.
 */
export const CvReparseResultSchema = z.union([
  MemberCvImportStatusSchema,
  z.enum(['TRY_AGAIN', 'FILE_MISSING', 'CHANGED_BY_MEMBER']),
]);

const RangeSchema = z.object({ min: z.number(), max: z.number() });

export const CvReparseDryRunResponseSchema = z.object({
  dryRun: z.literal(true),
  toRead: z.object({
    total: z.number().int(),
    nothingFound: z.number().int(),
    parseFailed: z.number().int(),
    memberUids: z.array(z.string()),
  }),
  skipped: z.object({
    deletedMember: z.number().int(),
    rejectedMember: z.number().int(),
    fileMissing: z.number().int(),
  }),
  /** Part of `toRead`: the storage did not say whether the file exists. */
  fileNotChecked: z.number().int(),
  /** Taken by an earlier run, and still without jobs. */
  alreadyReread: z.object({ total: z.number().int(), memberUids: z.array(z.string()) }),
  estimate: z.object({ modelCalls: RangeSchema, costUsd: RangeSchema, assumption: z.string() }),
});

export const CvReparseRunResponseSchema = z.object({
  dryRun: z.literal(false),
  /** CVs of this call that need no other read. */
  done: z.number().int(),
  /** CVs of the same scope that a next call would read, those with `TRY_AGAIN` included. */
  remaining: z.number().int(),
  /** Why the call read fewer CVs than `batchSize` while some remain. */
  stoppedBy: z.enum(['TIME', 'ERRORS']).nullable(),
  results: z.array(
    z.object({ memberUid: z.string(), oldStatus: MemberCvImportStatusSchema, newStatus: CvReparseResultSchema })
  ),
});

export const CvReparseResponseSchema = z.union([CvReparseDryRunResponseSchema, CvReparseRunResponseSchema]);

export type CvReparseRequest = z.infer<typeof CvReparseRequestSchema>;
export type CvReparseResult = z.infer<typeof CvReparseResultSchema>;
export type CvReparseDryRunResponse = z.infer<typeof CvReparseDryRunResponseSchema>;
export type CvReparseRunResponse = z.infer<typeof CvReparseRunResponseSchema>;
export type CvReparseResponse = z.infer<typeof CvReparseResponseSchema>;
