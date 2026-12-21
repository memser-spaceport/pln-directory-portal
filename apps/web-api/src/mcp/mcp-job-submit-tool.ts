import { UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { CreateJobSubmissionSchema, ROLE_SENIORITY_VALUES } from 'libs/contracts/src/schema/job-opening-submission';
import { WorkModeSchema } from 'libs/contracts/src/schema/publishable-job';
import type { JobOpeningSubmissionsService } from '../job-openings/job-opening-submissions.service';
import { assertOwnEmail } from './mcp-profile-coverage-tools';
import { McpToolDef } from './mcp-tools';
import { refuseUnknown } from './mcp-write-tools';

export const SUBMIT_JOB_FIELDS = [
  'teamUid',
  'roleTitle',
  'roleCategory',
  'descriptionHtml',
  'seniority',
  'workMode',
  'location',
  'applyUrl',
] as const;

/**
 * LAB-3615 R6: `submit_job`, the job submit form (`POST /v1/job-openings/submissions`) as an MCP tool. The same body
 * schema, the same 422 field errors and the same service, so the same who-can-submit rule, In review state and
 * Telegram alert. No second confirm on MCP.
 */
export function submitJobTool(deps: {
  submissions: Pick<JobOpeningSubmissionsService, 'create' | 'findSameInReview'>;
}): McpToolDef {
  return {
    name: 'submit_job',
    description:
      'Submit a new job for one of your teams, the same as the job submit form. The job waits in review and is not ' +
      'on the public Job Board until a Directory Admin approves it. Required: teamUid, roleTitle, roleCategory (for ' +
      'example Engineering) and descriptionHtml. seniority, workMode, location and applyUrl are optional: send them ' +
      'only when the person gave them. Only an approved member of the team, or a Directory Admin, can submit. ' +
      'Sending the same job again while it is in review returns the first one.',
    visibility: 'always',
    keepUnknownArgs: true,
    // R6a: the four required fields are optional here, so a missing one gets the form's 422 text from
    // `parseJobSubmission`, not the MCP SDK's own validation message. The description says they are required.
    inputSchema: {
      teamUid: z.string().optional(),
      roleTitle: z.string().optional(),
      roleCategory: z.string().optional(),
      descriptionHtml: z.string().optional(),
      seniority: z.enum(ROLE_SENIORITY_VALUES).optional(),
      workMode: WorkModeSchema.optional(),
      location: z.array(z.string()).optional(),
      applyUrl: z.string().optional(),
    },
    execute: async (ctx, args = {}) => {
      refuseUnknown(args, [...SUBMIT_JOB_FIELDS]);
      const body = parseJobSubmission(args);
      const email = assertOwnEmail(ctx);
      const earlier = await deps.submissions.findSameInReview(email, body);
      if (earlier) {
        return {
          submitted: false,
          already_in_review: true,
          message: 'You already submitted this job and it is in review; nothing new was stored.',
          job: earlier,
        };
      }
      const job = await deps.submissions.create(email, body);
      return { submitted: true, job };
    },
  };
}

/** The form's body check and its 422 message (`JobOpeningsController.parseSubmission`). */
export function parseJobSubmission(args: Record<string, unknown>) {
  const parsed = CreateJobSubmissionSchema.safeParse(args);
  if (!parsed.success) {
    throw new UnprocessableEntityException(
      parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ')
    );
  }
  return parsed.data;
}
