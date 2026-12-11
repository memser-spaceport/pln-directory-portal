import { z } from 'zod';
import { WorkModeSchema } from './publishable-job';

export const ROLE_TITLE_MAX = 100;
export const ROLE_DESCRIPTION_MAX = 15000;
export const ROLE_APPLY_URL_MAX = 2000;

/** Empty stays empty. A value with no protocol gets https://. */
export function withHttpProtocol(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/** Empty stays empty. A value must be an http or https URL. */
export const ApplyUrlSchema = z
  .string()
  .trim()
  .transform(withHttpProtocol)
  .refine((value) => value.length <= ROLE_APPLY_URL_MAX, 'Link is too long')
  .refine((value) => {
    if (!value) return true;
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Enter an http or https link');

/** The board's seniority vocabulary. A free-text value would miss the filter rail. */
export const ROLE_SENIORITY_VALUES = [
  'Junior (L1-L2)',
  'Mid (L3)',
  'Senior (L4)',
  'Lead (L5)',
  'Principal+ (L6-L7)',
] as const;

const wholeQuery = (fallback: number, max: number) =>
  z
    .preprocess(
      (value) => (value === undefined || value === '' ? undefined : Number(value)),
      z.number().int().min(1).max(max)
    )
    .optional()
    .default(fallback);

/** LAB-3603 R4: an empty string, null or no value means "not given". */
const emptyToNull = (value: unknown) => (value === '' || value === undefined ? null : value);

/** LAB-3603 R3: only team, title, category and description are required. */
export const JobSubmissionFieldsSchema = z.object({
  roleTitle: z.string().trim().min(1).max(ROLE_TITLE_MAX),
  roleCategory: z.string().trim().min(1).max(100),
  seniority: z.preprocess(emptyToNull, z.enum(ROLE_SENIORITY_VALUES).nullable()).optional(),
  workMode: z.preprocess(emptyToNull, WorkModeSchema.nullable()).optional(),
  location: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  descriptionHtml: z.string().trim().min(1),
  applyUrl: ApplyUrlSchema.optional().nullable(),
});
export type JobSubmissionFields = z.infer<typeof JobSubmissionFieldsSchema>;

export const CreateJobSubmissionSchema = JobSubmissionFieldsSchema.extend({
  teamUid: z.string().trim().min(1),
});
export type CreateJobSubmission = z.infer<typeof CreateJobSubmissionSchema>;

export const DecideJobSubmissionSchema = z
  .object({
    status: z.enum(['APPROVED', 'REJECTED', 'OPEN']),
  })
  .strict();

export const PatchJobSubmissionSchema = z.union([DecideJobSubmissionSchema, JobSubmissionFieldsSchema.strict()]);
export type PatchJobSubmission = z.infer<typeof PatchJobSubmissionSchema>;

export const SetJobInactiveSchema = z.object({
  inactive: z.boolean(),
});
export type SetJobInactive = z.infer<typeof SetJobInactiveSchema>;

export const JOB_SUBMISSION_VIEW_STATUSES = ['IN_REVIEW', 'LIVE', 'REJECTED', 'INACTIVE', 'CLOSED'] as const;
export const JobSubmissionViewStatusSchema = z.enum(JOB_SUBMISSION_VIEW_STATUSES);
export type JobSubmissionViewStatus = z.infer<typeof JobSubmissionViewStatusSchema>;

const optionalQueryText = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).max(200).optional()
);

/** LAB-3603 R7, R8, R12: the list filters. This slice filters only on `IN_REVIEW`. */
export const JOB_SUBMISSION_LIST_STATUS_FILTERS = ['IN_REVIEW'] as const;

/** `status` and `teamUid` filter the rows before the page and the total. */
export const JobSubmissionListQuerySchema = z.object({
  page: wholeQuery(1, 10_000),
  limit: wholeQuery(20, 100),
  status: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(JOB_SUBMISSION_LIST_STATUS_FILTERS).optional()
  ),
  teamUid: optionalQueryText,
});
export type JobSubmissionListQuery = z.infer<typeof JobSubmissionListQuerySchema>;

export const JobSubmissionTeamSchema = z.object({
  uid: z.string(),
  name: z.string(),
});

export const JobSubmissionTeamsResponseSchema = z.object({
  teams: z.array(JobSubmissionTeamSchema),
  /** LAB-3603 R2: the caller's primary team when the caller can submit for it. Null otherwise. */
  primaryTeamUid: z.string().nullable(),
});

export const JobSubmissionListItemSchema = z.object({
  uid: z.string(),
  submissionUid: z.string().nullable(),
  jobOpeningUid: z.string().nullable(),
  teamUid: z.string(),
  teamName: z.string(),
  title: z.string(),
  status: JobSubmissionViewStatusSchema,
  roleCategory: z.string().nullable(),
  seniority: z.string().nullable(),
  workMode: z.string().nullable(),
  location: z.array(z.string()),
  descriptionHtml: z.string().nullable(),
  applyUrl: z.string().nullable(),
  isManual: z.boolean(),
  canEdit: z.boolean(),
  canDecide: z.boolean(),
  canApprove: z.boolean(),
  canResubmit: z.boolean(),
  canSetInactive: z.boolean(),
});
export type JobSubmissionListItem = z.infer<typeof JobSubmissionListItemSchema>;

export const JobSubmissionListResponseSchema = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
  items: z.array(JobSubmissionListItemSchema),
});
