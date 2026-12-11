import { z } from 'zod';
import { PAY_PERIODS, PaySchema } from './publishable-job';

const toStringArray = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === 'string' && v.length > 0);
  }
  if (typeof value !== 'string' || value.length === 0) {
    return [];
  }
  return [value];
};

const ListParam = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => toStringArray(v));

/** `portfolio`: the team has the "PL Portfolio" community affiliation. `network`: every other team. */
export const JOB_TEAM_TYPES = ['portfolio', 'network'] as const;
export const JobTeamTypeSchema = z.enum(JOB_TEAM_TYPES);
export type JobTeamType = z.infer<typeof JobTeamTypeSchema>;

/** The shape of a pay currency the filter accepts and the facet offers. */
export const PAY_CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** The pay filter's three parameters. A caller gives all three or none. */
export const JOB_PAY_FILTER_PARAMS = ['payMin', 'payCurrency', 'payPeriod'] as const;

// A cleared filter is absent. Other invalid values stay as given and fail validation.
const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v);
const toWholeNumber = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : emptyToUndefined(v));

const JobsListQueryObject = z.object({
  // Scopes the list to a single team. Used by the team profile's "Open roles"
  // section, which needs one team's postings rather than the whole board — and
  // reuses this endpoint so the two surfaces can't disagree about what "open"
  // means. Note `limit` pages TEAMS, not roles, so a scoped query returns all of
  // that team's roles in a single group.
  teamUid: z.string().optional(),
  // One job opening. The board's `?job=` deep link fetches the role even when
  // it is not on the first page of the current filters, so the drawer can open
  // from a shared or emailed link.
  jobUid: z.string().optional(),
  roleCategory: ListParam,
  seniority: ListParam,
  focus: ListParam,
  location: ListParam,
  workMode: ListParam,
  q: z.string().optional(),
  // Narrows the list to the roles the authenticated caller has saved, before
  // every other filter — the board's Saved tab. Requires a session: a saved
  // scope with no viewer is refused, never silently widened to the whole board.
  // Absent or false leaves every existing caller untouched.
  saved: z
    .preprocess((v) => v === true || v === 'true', z.boolean())
    .optional()
    .default(false),
  sort: z.enum(['newest', 'company_az', 'company_za']).optional().default('newest'),
  // Optional feed/list date window. Omitted = no date filter (existing jobs page).
  since: z.string().optional(),
  windowDays: z
    .preprocess(
      (v) => (v === undefined || v === '' ? undefined : Number(v)),
      z.number().int().min(1).max(365).optional()
    )
    .optional(),
  page: z
    .preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.number().int().min(1))
    .optional()
    .default(1),
  limit: z
    .preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.number().int().min(1).max(100))
    .optional()
    .default(50),
  // Narrows to roles of portfolio teams or of network teams.
  teamType: z.preprocess(emptyToUndefined, JobTeamTypeSchema.optional()),
  // The pay filter. A role matches when its payMax >= payMin in the same
  // currency and period. No currency conversion. Roles without pay never match.
  payMin: z.preprocess(toWholeNumber, z.number().int().min(0).optional()),
  payCurrency: z.preprocess(
    emptyToUndefined,
    z.string().regex(PAY_CURRENCY_PATTERN, 'payCurrency must be three uppercase letters').optional()
  ),
  payPeriod: z.preprocess(emptyToUndefined, z.enum(PAY_PERIODS).optional()),
});

export const JobsListQueryParams = JobsListQueryObject.superRefine((query, ctx) => {
  const missing = JOB_PAY_FILTER_PARAMS.filter((key) => query[key] === undefined);
  if (missing.length === 0 || missing.length === JOB_PAY_FILTER_PARAMS.length) {
    return;
  }
  for (const key of missing) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [key],
      message: `${key} is required when any of payMin, payCurrency or payPeriod is given`,
    });
  }
});

export type JobsListQuery = z.infer<typeof JobsListQueryParams>;

export const JobRoleSchema = z.object({
  uid: z.string(),
  roleTitle: z.string(),
  roleCategory: z.string().nullable(),
  seniority: z.string().nullable(),
  location: z.array(z.string()),
  workMode: z.string().nullable(),
  applyUrl: z.string().nullable(),
  descriptionHtml: z.string().nullable(),
  lastUpdated: z.string(),
  postedDate: z.string().nullable(),
  detectionDate: z.string(),
  // Sub-organisation label the hiring team publishes (for example "PL Infra"). Null for most crawled roles.
  department: z.string().nullable(),
  // Public pay range, present only when the hiring team published all four parts.
  pay: PaySchema.nullable(),
  equityNote: z.string().nullable(),
  // Aggregate "I'm interested" count. Always present (0 when none).
  interestedCount: z.number().int().min(0),
  // True when the authenticated caller has marked interest. Always false
  // for anonymous requests.
  viewerIsInterested: z.boolean(),
  // True when a Directory Admin approved a form submission into this row.
  isManual: z.boolean(),
  // Null on older crawler rows. INTEGRATION rows cannot be hidden by a team lead.
  managedBy: z.enum(['ENRICHMENT', 'INTEGRATION', 'MANUAL']).nullable(),
});

export const JobTeamSchema = z.object({
  uid: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  focusAreas: z.array(z.string()),
  subFocusAreas: z.array(z.string()),
  jobReferEmail: z.string().email().nullable(),
  inAppApplyAvailable: z.boolean(),
  // Interest in the team itself rather than in one of its roles. Always
  // present (0 / false when none, and false for anonymous requests).
  interestedInTeamCount: z.number().int().min(0),
  viewerIsInterestedInTeam: z.boolean(),
  // Set when the group is a source board listed under the host team (e.g. "MetaMask" under
  // Consensys): `name` is the board's, there is no team page, and `uid` is the host team's.
  // Absent on responses that don't group by board (GET /for-you).
  boardGroup: z.string().nullable().optional(),
});

export const JobTeamGroupSchema = z.object({
  team: JobTeamSchema,
  totalRoles: z.number().int(),
  roles: z.array(JobRoleSchema),
});

/**
 * The board list's team: the shared team shape plus its team type, so the card
 * can show a label. List-specific, so `GET /for-you` keeps the shared shape.
 */
export const JobsListTeamSchema = JobTeamSchema.extend({
  teamType: JobTeamTypeSchema,
  boardGroup: z.string().nullable(),
});

export const JobsListTeamGroupSchema = JobTeamGroupSchema.extend({
  team: JobsListTeamSchema,
});

export const JobsListResponseSchema = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
  groups: z.array(JobsListTeamGroupSchema),
  totalGroups: z.number().int(),
  totalRoles: z.number().int(),
});

/**
 * `GET /v1/job-openings/for-you` — the newsfeed's personalized hiring roll-ups.
 *
 * The list response's shape minus its paging fields, which this endpoint has
 * none of: it answers with one ranked, bounded set for the signed-in member.
 * Group and role shapes are shared with the board on purpose, so the feed card
 * renders the same object the board does.
 */
export const JobsForYouResponseSchema = z.object({
  groups: z.array(JobTeamGroupSchema),
});

export const JobFacetItemSchema = z.object({
  value: z.string(),
  count: z.number().int(),
});

export const JobFacetTreeItemSchema = z.object({
  value: z.string(),
  count: z.number().int(),
  children: z.array(JobFacetItemSchema),
});

export const JobsFiltersResponseSchema = z.object({
  roleCategory: z.array(JobFacetItemSchema),
  seniority: z.array(JobFacetItemSchema),
  focus: z.array(JobFacetTreeItemSchema),
  location: z.array(JobFacetItemSchema),
  workMode: z.array(JobFacetItemSchema),
  // Always both values, `portfolio` then `network`, with zero counts included.
  // Counted without the teamType filter.
  teamType: z.array(JobFacetItemSchema.extend({ value: JobTeamTypeSchema })),
  // Values present on roles with a public pay range. Counted without the pay filter.
  payCurrency: z.array(JobFacetItemSchema),
  payPeriod: z.array(JobFacetItemSchema),
  // number of jobs saved for member
  saved: z.number().optional(),
});

export const JobCrawlIndexItemSchema = z.object({
  uid: z.string(),
  updatedAt: z.string(),
  /**
   * When the posting itself last changed, as far as the board knows (LAB-3094): when it went live on the board,
   * else its own posted date, else when it was first detected. `updatedAt` moves on every nightly sync, so it is not.
   */
  lastModified: z.string(),
});

export const JobCrawlIndexResponseSchema = z.object({
  jobs: z.array(JobCrawlIndexItemSchema),
});

export const JobOpeningInterestStatusSchema = z.object({
  jobUid: z.string(),
  interestedCount: z.number().int().min(0),
  viewerIsInterested: z.boolean(),
  note: z.string().nullable(),
});

export type JobOpeningInterestStatus = z.infer<typeof JobOpeningInterestStatusSchema>;

export const JobOpeningInterestSchema = z.object({
  uid: z.string(),
  jobUid: z.string(),
  interestedAt: z.string(),
  note: z.string().nullable(),
});

export const JobOpeningInterestListResponseSchema = z.object({
  interests: z.array(JobOpeningInterestSchema),
});

/**
 * A member's private bookmark on a role. No aggregate count, unlike interest:
 * how many people saved a job is nobody's business, including the team's.
 */
export const SavedJobStatusSchema = z.object({
  jobUid: z.string(),
  viewerHasSaved: z.boolean(),
});

export type SavedJobStatus = z.infer<typeof SavedJobStatusSchema>;

export const SavedJobSchema = z.object({
  uid: z.string(),
  jobUid: z.string(),
  savedAt: z.string(),
});

/** The whole list, unpaged: a jobUid absent from it means "not saved". */
export const SavedJobsListResponseSchema = z.object({
  savedJobs: z.array(SavedJobSchema),
});

/** Counted after trim. Longer notes are rejected, not truncated. */
export const JOB_INTEREST_NOTE_MAX = 280;

export const MarkJobInterestSchema = z.object({
  note: z.string().trim().max(JOB_INTEREST_NOTE_MAX).nullish(),
});

export type MarkJobInterestInput = z.infer<typeof MarkJobInterestSchema>;

/** Same cap as a job application's cover letter. */
export const MarkTeamInterestSchema = z.object({
  message: z.string().trim().max(2000).optional(),
});

export type MarkTeamInterestInput = z.infer<typeof MarkTeamInterestSchema>;

export const TeamInterestStatusSchema = z.object({
  teamUid: z.string(),
  interestedCount: z.number().int().min(0),
  viewerIsInterested: z.boolean(),
});

export type TeamInterestStatus = z.infer<typeof TeamInterestStatusSchema>;
