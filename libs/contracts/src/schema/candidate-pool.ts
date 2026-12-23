import { z } from 'zod';

/** The Reach out message cap. The form shows the same limit. */
export const CANDIDATE_POOL_MESSAGE_MAX = 1000;

/**
 * The `Member.uiFlags` key for "has seen the Candidates launch modal" (LAB-3729).
 * The frontend writes it through `PATCH /v1/members/:uid/ui-flags` when the
 * member closes the modal; the backend only reads it. Matches `UI_FLAG_KEY_REGEX`.
 */
export const CANDIDATES_ANNOUNCEMENT_UI_FLAG = 'candidates_announcement';

export const CandidatePoolJobSearchStatusSchema = z.enum(['actively-looking', 'open-to-right-role']);

export const CandidatePoolOpenRoleSchema = z.object({
  uid: z.string(),
  title: z.string(),
});
export type CandidatePoolOpenRole = z.infer<typeof CandidatePoolOpenRoleSchema>;

/** A team that opens the page to the caller: one they lead, or where they have a founder or recruiting title (LAB-3743). */
export const CandidatePoolLeadTeamSchema = z.object({
  uid: z.string(),
  name: z.string(),
  openRoles: z.array(CandidatePoolOpenRoleSchema),
});
export type CandidatePoolLeadTeam = z.infer<typeof CandidatePoolLeadTeamSchema>;

/** Navbar gate. `canAccess` is false for a signed-in member who may not open the pool. Never 403. */
export const CandidatePoolAccessResponseSchema = z.object({
  canAccess: z.boolean(),
  leadTeams: z.array(CandidatePoolLeadTeamSchema),
});
export type CandidatePoolAccessResponse = z.infer<typeof CandidatePoolAccessResponseSchema>;

/** The AI summary of a candidate (LAB-3740). `points` is empty when the source is the profile bio and not a CV. */
export const CandidateAiSummarySchema = z.object({
  source: z.enum(['cv', 'profile']),
  brief: z.string(),
  points: z.array(z.string()),
});
export type CandidateAiSummary = z.infer<typeof CandidateAiSummarySchema>;

/**
 * One Job Aspirant in the pool. Thin enough for the row. The profile page still
 * reads `/members/:uid`. `searchText` is the CV and bio text the rail searches.
 * `completenessScore` orders the list and is never drawn.
 */
export const CandidatePoolItemSchema = z.object({
  uid: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  title: z.string().nullable(),
  company: z.string().nullable(),
  location: z.string().nullable(),
  country: z.string().nullable(),
  jobSearchStatus: CandidatePoolJobSearchStatusSchema.nullable(),
  skills: z.array(z.string()),
  years: z.number().int().nullable(),
  joinedAt: z.string(),
  hasCv: z.boolean(),
  cvFileName: z.string().nullable(),
  completenessScore: z.number().min(0).max(1),
  searchText: z.string(),
  /** Null when there is no summary to show: the feature is off, it is not made yet, or the CV or bio changed since. */
  aiSummary: CandidateAiSummarySchema.nullable(),
  /**
   * Whether the caller can ask the LabOS agent about this person (LAB-3783): the switch is on, the person is on its list
   * and the caller has the agent. Show "Ask the agent" only when it is true.
   */
  agentAvailable: z.boolean(),
  /**
   * Whether the agent reads the text of the CV (LAB-3783). Not the same as `hasCv`, which is true for every uploaded file:
   * a CV that is still being read, could not be read, or has no job and no skill left after the redaction gives false. It does not depend on the caller
   * or the switch, so read it together with `agentAvailable`.
   */
  agentReadsCv: z.boolean(),
});
export type CandidatePoolItem = z.infer<typeof CandidatePoolItemSchema>;

export const CandidatePoolResponseSchema = z.object({
  candidates: z.array(CandidatePoolItemSchema),
  leadTeams: z.array(CandidatePoolLeadTeamSchema),
});
export type CandidatePoolResponse = z.infer<typeof CandidatePoolResponseSchema>;

export const CandidatePoolReachOutBodySchema = z.object({
  message: z.string().trim().min(1).max(CANDIDATE_POOL_MESSAGE_MAX),
});
export type CandidatePoolReachOutBody = z.infer<typeof CandidatePoolReachOutBodySchema>;

export const CandidatePoolReachOutResponseSchema = z.object({
  sent: z.literal(true),
});
export type CandidatePoolReachOutResponse = z.infer<typeof CandidatePoolReachOutResponseSchema>;

/** Candidates launch modal gate (LAB-3729). `show` is false for everyone who should not see it. Never 403 or 404. */
export const CandidatePoolAnnouncementResponseSchema = z.object({
  show: z.boolean(),
});
export type CandidatePoolAnnouncementResponse = z.infer<typeof CandidatePoolAnnouncementResponseSchema>;
