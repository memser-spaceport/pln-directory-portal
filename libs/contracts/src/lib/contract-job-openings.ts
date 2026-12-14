import { z } from 'zod';
import { initContract } from '@ts-rest/core';
import {
  JobCrawlIndexResponseSchema,
  JobOpeningInterestListResponseSchema,
  JobOpeningInterestStatusSchema,
  JobsFiltersResponseSchema,
  JobsForYouResponseSchema,
  JobsListQueryParams,
  JobsListResponseSchema,
  JobTeamGroupSchema,
  MarkJobInterestSchema,
  MarkTeamInterestSchema,
  SavedJobsListResponseSchema,
  SavedJobStatusSchema,
  TeamInterestStatusSchema,
} from '../schema/job-opening';
import {
  CreateJobApplicationSchema,
  JobApplicationListResponseSchema,
  JobApplicationResponseSchema,
  JobBoardSignUpResponseSchema,
  JobBoardSignUpSchema,
} from '../schema/job-application';
import {
  CreateJobReferralSchema,
  JobReferralDraftQuerySchema,
  JobReferralDraftResponseSchema,
  JobReferralResponseSchema,
} from '../schema/job-referral';
import {
  CreateJobSubmissionSchema,
  JobSubmissionListItemSchema,
  JobSubmissionListQuerySchema,
  JobSubmissionListResponseSchema,
  JobSubmissionTeamsResponseSchema,
  PatchJobSubmissionSchema,
  SetJobInactiveSchema,
} from '../schema/job-opening-submission';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();

export const apiJobOpenings = contract.router({
  getJobs: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings`,
    query: JobsListQueryParams,
    responses: {
      200: JobsListResponseSchema,
      400: z.object({ message: z.string() }),
    },
    summary: 'List open job postings grouped by team',
  },
  getJobFilters: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/filters`,
    query: JobsListQueryParams,
    responses: {
      200: JobsFiltersResponseSchema,
      400: z.object({ message: z.string() }),
    },
    summary: 'Facet counts for the Jobs list',
  },
  getCrawlIndex: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/crawl-index`,
    responses: {
      200: JobCrawlIndexResponseSchema,
    },
    summary: 'Flat uid/updatedAt list of visible job openings for sitemaps',
  },
  getForYouJobs: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/for-you`,
    responses: {
      200: JobsForYouResponseSchema,
    },
    summary: "Personalized hiring roll-ups for the signed-in member's For You feed",
  },
  signUp: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/job-openings/sign-up`,
    body: JobBoardSignUpSchema,
    responses: {
      201: JobBoardSignUpResponseSchema,
    },
    summary: 'Create a Directory member from Job Board sign-up',
  },
  getMyApplications: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/applications`,
    responses: {
      200: JobApplicationListResponseSchema,
    },
    summary: "List the current member's Job Board applications",
  },
  applyToJob: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/applications`,
    pathParams: z.object({ uid: z.string() }),
    body: CreateJobApplicationSchema,
    responses: {
      201: JobApplicationResponseSchema,
    },
    summary: 'Apply to a job opening in-app',
  },
  getReferralDraft: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/referral-draft`,
    pathParams: z.object({ uid: z.string() }),
    query: JobReferralDraftQuerySchema,
    responses: {
      200: JobReferralDraftResponseSchema,
    },
    summary: 'Pre-filled referral note text for the "Refer" modal',
  },
  referJob: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/referrals`,
    pathParams: z.object({ uid: z.string() }),
    body: CreateJobReferralSchema,
    responses: {
      201: JobReferralResponseSchema,
    },
    summary: 'Refer a Directory member for a job opening',
  },
  getMyInterests: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/interests`,
    responses: {
      200: JobOpeningInterestListResponseSchema,
    },
    summary: "List the current member's Job Board interests",
  },
  markJobInterest: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/interest`,
    pathParams: z.object({ uid: z.string() }),
    body: MarkJobInterestSchema.optional(),
    responses: {
      200: JobOpeningInterestStatusSchema,
    },
    summary: "Mark the current member's interest in a job opening (idempotent)",
  },
  removeJobInterest: {
    method: 'DELETE',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/interest`,
    pathParams: z.object({ uid: z.string() }),
    body: z.object({}).optional(),
    responses: {
      200: JobOpeningInterestStatusSchema,
    },
    summary: "Remove the current member's interest in a job opening (idempotent)",
  },
  markTeamInterest: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/job-openings/teams/:uid/interest`,
    pathParams: z.object({ uid: z.string() }),
    body: MarkTeamInterestSchema.optional(),
    responses: {
      200: TeamInterestStatusSchema,
    },
    summary: "Mark the current member's interest in a team, with no job attached (idempotent)",
  },
  getMySavedJobs: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/saved`,
    responses: {
      200: SavedJobsListResponseSchema,
    },
    summary: "List the current member's saved job openings",
  },
  saveJob: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/save`,
    pathParams: z.object({ uid: z.string() }),
    body: z.object({}).optional(),
    responses: {
      200: SavedJobStatusSchema,
    },
    summary: 'Save a job opening for the current member (idempotent)',
  },
  unsaveJob: {
    method: 'DELETE',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/save`,
    pathParams: z.object({ uid: z.string() }),
    body: z.object({}).optional(),
    responses: {
      200: SavedJobStatusSchema,
    },
    summary: "Remove the current member's save of a job opening (idempotent)",
  },
  getSubmissionTeams: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/submission-teams`,
    responses: {
      200: JobSubmissionTeamsResponseSchema,
    },
    summary: "Teams the signed-in member can name on Submit a role",
  },
  listSubmissions: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/submissions`,
    query: JobSubmissionListQuerySchema,
    responses: {
      200: JobSubmissionListResponseSchema,
    },
    summary: 'Submitted roles and hidden enriched roles this viewer may see',
  },
  createSubmission: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/job-openings/submissions`,
    body: CreateJobSubmissionSchema,
    responses: {
      201: JobSubmissionListItemSchema,
    },
    summary: 'Submit a role for admin review',
  },
  patchSubmission: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/job-openings/submissions/:uid`,
    pathParams: z.object({ uid: z.string() }),
    body: PatchJobSubmissionSchema,
    responses: {
      200: JobSubmissionListItemSchema,
    },
    summary: 'Edit a submitted role, or approve or reject it',
  },
  setJobInactive: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid/inactive`,
    pathParams: z.object({ uid: z.string() }),
    body: SetJobInactiveSchema,
    responses: {
      200: JobSubmissionListItemSchema,
    },
    summary: 'Hide a manual or enriched role, or bring it back',
  },
  getJob: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/job-openings/:uid`,
    pathParams: z.object({ uid: z.string() }),
    responses: {
      200: JobTeamGroupSchema,
    },
    summary: 'One visible job opening with its hiring team',
  },
});
