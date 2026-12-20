jest.mock('../team-news/team-news.service', () => ({ TeamNewsService: jest.fn() }));
jest.mock('../team-news/team-news-query.service', () => ({ TeamNewsQueryService: jest.fn() }));
jest.mock('../members/members.service', () => ({ MembersService: jest.fn() }));
jest.mock('../members/members.hooks.service', () => ({ MembersHooksService: jest.fn() }));
jest.mock('../members/investor-profile.service', () => ({ InvestorProfileService: jest.fn() }));
jest.mock('../notification-settings/notification-settings.service', () => ({ NotificationSettingsService: jest.fn() }));
jest.mock('../pl-events/pl-event-guests.service', () => ({ PLEventGuestsService: jest.fn() }));
jest.mock('../pl-events/pl-event-locations.service', () => ({ PLEventLocationsService: jest.fn() }));
jest.mock('../teams/teams.service', () => ({ TeamsService: jest.fn() }));
jest.mock('../projects/projects.service', () => ({ ProjectsService: jest.fn() }));
jest.mock('../team-enrichment/team-enrichment.service', () => ({ TeamEnrichmentService: jest.fn() }));

import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { ZodError } from 'zod';
import { CreateJobSubmissionSchema } from 'libs/contracts/src/schema/job-opening-submission';
import { MCP_TOOL_SCOPES } from './mcp-scopes.registry';
import { submitJobTool } from './mcp-job-submit-tool';
import { McpActorContext } from './mcp-tools';

const CTX: McpActorContext = {
  memberUid: 'm-1',
  name: 'Ada',
  email: 'ada@example.com',
  permissions: new Set(),
  authorizationUid: 'auth-1',
  clientName: 'Claude Code',
  agentAccess: 'write',
};

const ARGS = {
  teamUid: 'team-1',
  roleTitle: 'Protocol Engineer',
  roleCategory: 'Engineering',
  descriptionHtml: '<p>Build things</p>',
};

/** The form's 422 text for the same body (`JobOpeningsController.parseSubmission`). */
function formError(body: unknown): string {
  try {
    CreateJobSubmissionSchema.parse(body);
  } catch (err) {
    return (err as ZodError).errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ');
  }
  throw new Error('the body is valid');
}

function setup() {
  const submissions = {
    create: jest.fn(async (_email: string, body: any) => {
      if (body.teamUid !== 'team-1') throw new ForbiddenException('Not a member of this team');
      return { uid: 'sub-1', status: 'IN_REVIEW', teamUid: body.teamUid, roleTitle: body.roleTitle };
    }),
  };
  return { tool: submitJobTool({ submissions: submissions as any }), submissions };
}

describe('MCP submit_job (LAB-3615 R6)', () => {
  it('creates the job through the form service as the caller, with no second confirm', async () => {
    const h = setup();
    const result = await h.tool.execute(CTX, { ...ARGS, seniority: 'Senior (L4)', location: ['Remote'] });
    expect(result).toEqual({ submitted: true, job: expect.objectContaining({ uid: 'sub-1', status: 'IN_REVIEW' }) });
    expect(h.submissions.create).toHaveBeenCalledTimes(1);
    expect(h.submissions.create).toHaveBeenCalledWith('ada@example.com', {
      ...ARGS,
      descriptionHtml: '<p>Build things</p>',
      seniority: 'Senior (L4)',
      location: ['Remote'],
    });
  });

  it.each(['roleTitle', 'roleCategory', 'descriptionHtml', 'teamUid'])(
    'returns the form field error for a missing %s and creates nothing',
    async (field) => {
      const h = setup();
      const args: Record<string, unknown> = { ...ARGS, [field]: '' };
      const error = await h.tool.execute(CTX, args).catch((e) => e);
      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect(error.message).toBe(formError(args));
      expect(error.message).toContain(field);
      expect(h.submissions.create).not.toHaveBeenCalled();
    }
  );

  it.each(['roleTitle', 'roleCategory', 'descriptionHtml', 'teamUid'])(
    'returns the form field error when %s is not sent at all',
    async (field) => {
      const h = setup();
      const args: Record<string, unknown> = { ...ARGS };
      delete args[field];
      const error = await h.tool.execute(CTX, args).catch((e) => e);
      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect(error.message).toBe(formError(args));
      expect(error.message).toBe(`${field}: Required`);
      expect(h.submissions.create).not.toHaveBeenCalled();
    }
  );

  it('gives the form refusal for a team the caller cannot submit for', async () => {
    const h = setup();
    const error = await h.tool.execute(CTX, { ...ARGS, teamUid: 'team-2' }).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.message).toBe('Not a member of this team');
  });

  it('refuses an unknown argument', async () => {
    const h = setup();
    await expect(h.tool.execute(CTX, { ...ARGS, status: 'APPROVED' })).rejects.toThrow();
    expect(h.submissions.create).not.toHaveBeenCalled();
  });

  it('is on the reviewed allowlist under the profile write scope', () => {
    expect(MCP_TOOL_SCOPES.submit_job).toEqual({ scope: 'profile', level: 'write' });
  });
});
