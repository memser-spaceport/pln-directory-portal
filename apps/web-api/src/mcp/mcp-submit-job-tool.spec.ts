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
  const stored: any[] = [];
  const submissions = {
    create: jest.fn(async (_email: string, body: any) => {
      if (body.teamUid !== 'team-1') throw new ForbiddenException('Not a member of this team');
      const job = {
        uid: `sub-${stored.length + 1}`,
        status: 'IN_REVIEW',
        teamUid: body.teamUid,
        roleTitle: body.roleTitle,
      };
      stored.push({ ...job, descriptionHtml: body.descriptionHtml });
      return job;
    }),
    // The service reads the same team, title (any case) and description among the caller's In review submissions.
    findSameInReview: jest.fn(
      async (_email: string, body: any) =>
        stored.find(
          (row) =>
            row.teamUid === body.teamUid &&
            row.roleTitle.toLowerCase() === body.roleTitle.toLowerCase() &&
            row.descriptionHtml === body.descriptionHtml
        ) ?? null
    ),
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

  it('LAB-3697: the same job again while in review returns the first one and creates nothing', async () => {
    const h = setup();
    const first: any = await h.tool.execute(CTX, { ...ARGS });
    const again: any = await h.tool.execute(CTX, { ...ARGS, roleTitle: 'protocol engineer' });
    expect(again).toMatchObject({ submitted: false, already_in_review: true, job: { uid: first.job.uid } });
    expect(h.submissions.create).toHaveBeenCalledTimes(1);
    await h.tool.execute(CTX, { ...ARGS, descriptionHtml: '<p>Build other things</p>' });
    expect(h.submissions.create).toHaveBeenCalledTimes(2);
  });

  it('LAB-3695: refuses an apply link with another scheme, and keeps adding https:// to a bare host', async () => {
    const h = setup();
    for (const applyUrl of ['ftp://example.com/apply', 'mailto:jobs@example.com', 'javascript:alert(1)']) {
      await expect(h.tool.execute(CTX, { ...ARGS, applyUrl })).rejects.toThrow('applyUrl: Enter an http or https link');
    }
    await h.tool.execute(CTX, { ...ARGS, applyUrl: 'example.com:8080/apply' });
    expect(h.submissions.create).toHaveBeenCalledWith(
      'ada@example.com',
      expect.objectContaining({ applyUrl: 'https://example.com:8080/apply' })
    );
  });

  it('LAB-3696: refuses markup in the title, the category and a location', async () => {
    const h = setup();
    const error = await h.tool
      .execute(CTX, {
        ...ARGS,
        roleTitle: '<img src=x onerror=alert(1)> Engineer',
        roleCategory: '<svg onload=alert(2)>',
        location: ['<b>x</b>'],
      })
      .catch((e) => e);
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error.message).toBe(
      'roleTitle: HTML is not allowed here; roleCategory: HTML is not allowed here; location.0: HTML is not allowed here'
    );
    await h.tool.execute(CTX, { ...ARGS, roleTitle: 'R&D Engineer <3' });
    expect(h.submissions.create).toHaveBeenCalledTimes(1);
  });

  it('is on the reviewed allowlist under the profile write scope', () => {
    expect(MCP_TOOL_SCOPES.submit_job).toEqual({ scope: 'profile', level: 'write' });
  });
});
