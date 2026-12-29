// Same light mocks as labos-agent.spec.ts and the MCP write tool specs. The real MCP tools run against fakes.
jest.mock('../guards/user-token-validation.guard', () => ({ UserTokenValidation: class UserTokenValidation {} }));
jest.mock('../husky/husky-ai.service', () => ({ HuskyAiService: jest.fn() }));
jest.mock('../team-news/team-news.service', () => ({ TeamNewsService: jest.fn() }));
jest.mock('../team-news/team-news-query.service', () => ({ TeamNewsQueryService: jest.fn() }));
jest.mock('../team-news/team-news-suggestions.service', () => ({ TeamNewsSuggestionsService: jest.fn() }));
jest.mock('../mcp/mcp-tool-catalog', () => ({ McpToolCatalog: jest.fn() }));
jest.mock('../access-control-v2/services/access-control-v2.service', () => ({ AccessControlV2Service: jest.fn() }));
jest.mock('../members/members.service', () => ({ MembersService: jest.fn() }));
jest.mock('../members/members.hooks.service', () => ({ MembersHooksService: jest.fn() }));
jest.mock('../pl-events/pl-event-guests.service', () => ({ PLEventGuestsService: jest.fn() }));
jest.mock('../pl-events/pl-event-locations.service', () => ({ PLEventLocationsService: jest.fn() }));
jest.mock('../teams/teams.service', () => ({ TeamsService: jest.fn() }));
jest.mock('../projects/projects.service', () => ({ ProjectsService: jest.fn() }));
jest.mock('../notification-settings/notification-settings.service', () => ({ NotificationSettingsService: jest.fn() }));
jest.mock('../notification-settings/suggested-candidates-email-preference.service', () => ({
  SuggestedCandidatesEmailPreferenceService: jest.fn(),
}));
jest.mock('../notifications/notification-service.client', () => ({ NotificationServiceClient: jest.fn() }));
jest.mock('../demo-days/demo-days.service', () => ({ DemoDaysService: jest.fn() }));
jest.mock('../demo-days/demo-day-engagement.service', () => ({ DemoDayEngagementService: jest.fn() }));
jest.mock('../member-experiences/member-experiences.service', () => ({ MemberExperiencesService: jest.fn() }));
jest.mock('../follows/follows.service', () => ({ FollowsService: jest.fn() }));
jest.mock('../job-openings/job-openings-saved.service', () => ({ JobOpeningsSavedService: jest.fn() }));
jest.mock('../job-openings/job-openings-query.service', () => ({ JobOpeningsQueryService: jest.fn() }));
jest.mock('../job-alerts/job-alerts.service', () => ({ JobAlertsService: jest.fn() }));
jest.mock('../intro-requests/intro-requests.service', () => ({ IntroRequestsService: jest.fn() }));
jest.mock('ai', () => ({ tool: (def: unknown) => def }));

import { ForbiddenException, Logger } from '@nestjs/common';
import { APP_ENV } from '../utils/constants';
import { experienceTools } from '../mcp/mcp-member-action-tools';
import { MCP_SCOPE_KEYS } from 'libs/contracts/src/schema/mcp-scopes';
import { appTools } from '../mcp/mcp-tool-plan';
import { toolsForPermissions } from '../mcp/mcp-tools';
import { directoryWriteTools, profileTools } from '../mcp/mcp-write-tools';
import { submitJobTool } from '../mcp/mcp-job-submit-tool';
import { submitEventTool } from '../mcp/mcp-event-submit-tool';
import { LabosAgentAccessService } from './labos-agent-access.service';
import { LabosAgentController } from './labos-agent.controller';
import { LabosAgentProposalStore, proposalRecordKey } from './labos-agent-proposals';
import { LabosAgentService } from './labos-agent.service';

const WRITE_TOOLS = [
  'update_my_profile',
  'add_experience',
  'update_experience',
  'update_team',
  'submit_job',
  'submit_event',
];
/** Admin caps with no limit: every scope at write. */
const ALL_WRITE = Object.fromEntries(MCP_SCOPE_KEYS.map((key) => [key, 'write']));

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const VALID = { threadId: 'thread-1', chatId: 'chat-1', message: 'Change my bio' };

function fakeCache() {
  const data = new Map<string, unknown>();
  return {
    data,
    get: jest.fn(async (key: string) => data.get(key)),
    set: jest.fn(async (key: string, value: unknown) => void data.set(key, JSON.parse(JSON.stringify(value)))),
    del: jest.fn(async (key: string) => (data.delete(key) ? 1 : 0)),
  };
}

function setup() {
  process.env.ENVIRONMENT = APP_ENV.DEV;
  let callerUid = 'member-1';
  const leads = new Set(['team-led']);
  /** LAB-3814: the teams where the member is a Team Admin. */
  const admins = new Set<string>();
  const member = () => ({
    uid: 'member-1',
    name: 'Ada',
    bio: 'Old bio',
    moreDetails: null,
    githubHandler: 'ada-old',
    telegramHandler: null,
    linkedinHandler: null,
    twitterHandler: null,
    discordHandler: null,
    officeHours: null,
    openToWork: false,
    jobSearchStatus: null,
    skills: [],
    location: null,
    teamMemberRoles: [
      ...[...leads].map((teamUid) => ({ teamUid, teamLead: true, teamAdmin: false })),
      ...[...admins].map((teamUid) => ({ teamUid, teamLead: false, teamAdmin: true })),
    ],
  });
  const team = {
    uid: 'team-led',
    name: 'Team Led',
    shortDescription: 'Old pitch',
    fundingStage: null,
    industryTags: [],
  };
  const experience = {
    uid: 'exp-1',
    memberUid: 'member-1',
    title: 'Engineer',
    company: 'Acme',
    location: null,
    startDate: new Date('2024-03-01'),
    endDate: null,
    isCurrent: true,
  };
  // The host lookups send `{ uid: { in } }`, alone or inside `AND` with the visibility rules (LAB-3655).
  const uidsIn = (where: any): string[] => where.uid?.in ?? where.AND?.find((part: any) => part.uid)?.uid.in ?? [];
  const prisma = {
    // LAB-3687: the earlier same submission; none here.
    pLEvent: { findMany: jest.fn(async (): Promise<any[]> => []) },
    member: {
      findUnique: jest.fn(async () => ({ uid: callerUid, deletedAt: null })),
      // LAB-3620: the event host lookup by uid.
      findMany: jest.fn(async ({ where }) =>
        [{ uid: 'member-2', name: 'Grace Hopper' }].filter((row) => uidsIn(where).includes(row.uid))
      ),
    },
    teamMemberRole: {
      findFirst: jest.fn(async ({ where }) =>
        where.memberUid === 'member-1'
          ? member().teamMemberRoles.find((row) => row.teamUid === where.teamUid) ?? null
          : null
      ),
    },
    team: {
      findFirst: jest.fn(async ({ where }) => (where.uid === team.uid ? team : null)),
      findMany: jest.fn(async ({ where }) =>
        [{ uid: 'team-led', name: 'Team Led' }].filter((row) => uidsIn(where).includes(row.uid))
      ),
    },
    memberExperience: { findFirst: jest.fn(async ({ where }) => (where.uid === 'exp-1' ? experience : null)) },
    skill: { findMany: jest.fn(async () => []) },
  };
  const members = {
    findMemberByUid: jest.fn(async () => member()),
    updateMemberByUid: jest.fn(async () => ({ ...member(), email: 'ada@example.com' })),
  };
  const hooks = { postUpdateActions: jest.fn() };
  const experiences = {
    getAllMemberExperience: jest.fn(async () => [experience]),
    create: jest.fn(async (data) => ({ uid: 'exp-2', ...data })),
    update: jest.fn(async (uid, data) => ({ ...experience, ...data })),
  };
  const teams = { updateTeamProfileFields: jest.fn(async (uid, data) => ({ ...team, ...data })) };
  // LAB-3615: the job submit rules. Ada can submit for team-led and team-other; team-led is her primary team.
  const jobTeams: Record<string, string> = { 'team-led': 'Team Led', 'team-other': 'Team Other' };
  const jobRules = { primaryTeamUid: 'team-led' as string | null, allowed: new Set(Object.keys(jobTeams)) };
  const refuse = (teamUid: string) => {
    if (!jobRules.allowed.has(teamUid)) throw new ForbiddenException('Not a member of this team');
  };
  const submissions = {
    listTeams: jest.fn(async () => ({
      teams: Object.entries(jobTeams).map(([uid, name]) => ({ uid, name })),
      primaryTeamUid: jobRules.primaryTeamUid,
    })),
    checkCanSubmit: jest.fn(async (_email: string, teamUid: string) => {
      refuse(teamUid);
      return { uid: teamUid, name: jobTeams[teamUid] };
    }),
    create: jest.fn(async (_email: string, body: Record<string, unknown>) => {
      refuse(String(body.teamUid));
      return { uid: 'sub-1', status: 'IN_REVIEW', ...body };
    }),
    // LAB-3697: no earlier same submission here.
    findSameInReview: jest.fn(async (): Promise<any> => null),
  };
  // LAB-3620: the event write path. `forum` says whether the member's event is published at once.
  const eventRules = { forum: false };
  const eventWrite = {
    memberActor: jest.fn(async (member: { uid: string }) => ({ kind: 'member', memberUid: member.uid })),
    createEvent: jest.fn(async () => ({ uid: 'ev-1', status: eventRules.forum ? 'APPROVED' : 'PENDING' })),
  };
  /** Names of the write tools whose real `execute` ran. */
  const runs: string[] = [];
  const forPermissions = (permissions: Set<string>) =>
    toolsForPermissions(permissions, [
      ...profileTools(members as any, hooks as any, prisma as any),
      ...experienceTools(experiences as any, prisma as any),
      ...directoryWriteTools(teams as any, {} as any, members as any, prisma as any),
      submitJobTool({ submissions: submissions as any }),
      submitEventTool({ events: {} as any, eventWrite: eventWrite as any, prisma: prisma as any, images: {} as any }),
    ]).map((def) => ({
      ...def,
      execute: (ctx: any, args: any) => {
        if (WRITE_TOOLS.includes(def.name)) runs.push(def.name);
        return def.execute(ctx, args);
      },
    }));
  // The real caps step (`appTools` = `planTools` with app levels), as McpToolCatalog.forApp runs it.
  const catalog = {
    forPermissions,
    forApp: (permissions: Set<string>, caps: any) => appTools(forPermissions(permissions), caps),
  };
  let caps: Record<string, string> | Error = ALL_WRITE;
  const scopes = {
    adminCaps: jest.fn(async () => {
      if (caps instanceof Error) throw caps;
      return caps;
    }),
  };
  const accessControl = { getMemberAccess: jest.fn().mockResolvedValue({ effectivePermissions: [] }) };
  const cache = fakeCache();
  const husky = { createContextualToolsResponse: jest.fn().mockResolvedValue({}) };
  const threads = { find: jest.fn().mockResolvedValue(null), markProposal: jest.fn().mockResolvedValue(undefined) };
  const service = new LabosAgentService(
    prisma as any,
    new LabosAgentAccessService({ hasPermission: jest.fn().mockResolvedValue({ allowed: false }) } as any),
    husky as any,
    {} as any,
    catalog as any,
    accessControl as any,
    new LabosAgentProposalStore(cache as any),
    scopes as any,
    { findAgentTargetName: jest.fn(), findEligibleRequester: jest.fn() } as any,
    {} as any,
    {} as any,
    // LAB-3457: every thread id here is new (no saved thread).
    threads as any,
    // LAB-3358: the daily limit is not under test here.
    { take: jest.fn().mockResolvedValue(undefined) } as any,
    submissions as any
  );
  const controller = new LabosAgentController(service);
  const req = { userEmail: 'ada@example.com' };

  /** One chat turn: the agent tools as the model gets them, and the `proposals` the stream body ends with. */
  const chat = async (chatBody: Record<string, unknown> = VALID) => {
    await controller
      .chat(chatBody, req, { setHeader: jest.fn(), flushHeaders: jest.fn() } as any)
      .catch(() => undefined);
    const options = husky.createContextualToolsResponse.mock.calls.at(-1)[3];
    return {
      tools: options.extraTools as Record<string, { execute: (args: unknown) => Promise<string> }>,
      proposals: options.extraResponseFields.proposals as Array<Record<string, any>>,
    };
  };
  const propose = async (name: string, args: Record<string, unknown>, chatBody?: Record<string, unknown>) => {
    const turn = await chat(chatBody);
    const text = await turn.tools[name].execute(args);
    return { text, proposal: turn.proposals[0] };
  };
  const stored = (proposalId: string) => cache.data.get(proposalRecordKey(proposalId)) as Record<string, any>;
  const confirm = (proposalId: string, decision = 'confirm') =>
    controller.confirm({ proposalId, decision }, req).catch((error) => error);
  const writes = () =>
    members.updateMemberByUid.mock.calls.length +
    experiences.create.mock.calls.length +
    experiences.update.mock.calls.length +
    teams.updateTeamProfileFields.mock.calls.length +
    submissions.create.mock.calls.length +
    eventWrite.createEvent.mock.calls.length;
  return {
    propose,
    confirm,
    writes,
    leads,
    admins,
    members,
    experiences,
    teams,
    prisma,
    cache,
    runs,
    chat,
    stored,
    threads,
    submissions,
    jobRules,
    eventWrite,
    eventRules,
    setCaps: (next: Record<string, string> | Error) => (caps = next),
    setCaller: (uid: string) => (callerUid = uid),
  };
}

/** The error body as the client gets it; `statusCode` is the HTTP status. */
const body = (error: any) => ({ ...error.getResponse(), statusCode: error.getStatus() });

describe('LabOS agent action proposals (LAB-3299)', () => {
  const originalEnv = process.env.ENVIRONMENT;
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    process.env.ENVIRONMENT = originalEnv;
  });

  it('makes a profile proposal with old and new values, stores it for 15 minutes and writes nothing', async () => {
    const h = setup();
    const { text, proposal } = await h.propose('update_my_profile', { bio: 'New bio', githubHandler: '' });
    expect(text).toContain('Nothing is saved yet');
    expect(proposal).toEqual({
      proposalId: expect.stringMatching(/^ap_/),
      tool: 'update_my_profile',
      title: 'Update your Bio, GitHub',
      targetType: 'member',
      targetUid: 'member-1',
      changes: [
        { field: 'bio', label: 'Bio', oldValue: 'Old bio', newValue: 'New bio' },
        { field: 'githubHandler', label: 'GitHub', oldValue: 'ada-old', newValue: null },
      ],
      expiresAt: '2026-11-18T12:15:00.000Z',
    });
    expect(h.stored(proposal.proposalId)).toEqual(
      expect.objectContaining({ memberUid: 'member-1', tool: 'update_my_profile', status: 'open' })
    );
    expect(h.writes()).toBe(0);
  });

  it('refuses a field the real tool does not allow, with no proposal', async () => {
    const h = setup();
    const { text, proposal } = await h.propose('update_my_profile', { email: 'x@example.com' });
    expect(text).toContain('refused');
    expect(text).toContain('email');
    expect(proposal).toBeUndefined();
  });

  it('makes add_experience and update_experience proposals from current data', async () => {
    const h = setup();
    const added = await h.propose('add_experience', { title: 'CTO', company: 'Beta', startDate: '2025-01-01' });
    expect(added.proposal).toEqual(
      expect.objectContaining({
        tool: 'add_experience',
        title: 'Add CTO at Beta to your experience',
        changes: [
          { field: 'title', label: 'Title', oldValue: null, newValue: 'CTO' },
          { field: 'company', label: 'Company', oldValue: null, newValue: 'Beta' },
          { field: 'startDate', label: 'Start date', oldValue: null, newValue: '2025-01-01' },
        ],
      })
    );
    const updated = await h.propose('update_experience', { experienceUid: 'exp-1', title: 'Staff engineer' });
    expect(updated.proposal).toEqual(
      expect.objectContaining({
        tool: 'update_experience',
        title: 'Update your experience at Acme',
        changes: [{ field: 'title', label: 'Title', oldValue: 'Engineer', newValue: 'Staff engineer' }],
      })
    );
    const missing = await h.propose('update_experience', { experienceUid: 'exp-x', title: 'X' });
    expect(missing.text).toContain('Experience not found');
    expect(missing.proposal).toBeUndefined();
    expect(h.writes()).toBe(0);
  });

  it('gives a non-lead no update_team proposal and says the member cannot change the team', async () => {
    const h = setup();
    const refused = await h.propose('update_team', { teamUid: 'team-other', shortDescription: 'New' });
    expect(refused.text).toContain('cannot change the team');
    expect(refused.proposal).toBeUndefined();

    const lead = await h.propose('update_team', { teamUid: 'team-led', shortDescription: 'New pitch' });
    expect(lead.proposal).toEqual(
      expect.objectContaining({
        tool: 'update_team',
        title: 'Update Team Led',
        targetType: 'team',
        targetUid: 'team-led',
        changes: [
          { field: 'shortDescription', label: 'Short description', oldValue: 'Old pitch', newValue: 'New pitch' },
        ],
      })
    );
    expect(h.writes()).toBe(0);
  });
});

describe('C2 POST /v1/labos-agent/actions/confirm (LAB-3299)', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());

  it('runs the real tool once with the stored arguments and returns its result', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    const [first, second] = await Promise.all([h.confirm(proposal.proposalId), h.confirm(proposal.proposalId)]);
    const results = [first, second];
    const done = results.find((result) => result.status === 'done');
    const closed = results.find((result) => result !== done);
    expect(done).toEqual({
      proposalId: proposal.proposalId,
      status: 'done',
      tool: 'update_my_profile',
      summary: 'Your profile is updated: Bio.',
      result: expect.objectContaining({ updated: ['bio'] }),
    });
    expect(body(closed)).toEqual(expect.objectContaining({ statusCode: 409, code: 'PROPOSAL_CLOSED' }));
    expect(h.members.updateMemberByUid).toHaveBeenCalledTimes(1);
    expect(h.members.updateMemberByUid).toHaveBeenCalledWith('member-1', { bio: 'New bio' });
    expect(body(await h.confirm(proposal.proposalId))).toEqual(expect.objectContaining({ code: 'PROPOSAL_CLOSED' }));
  });

  it('cancel closes the proposal and writes nothing', async () => {
    const h = setup();
    const { proposal } = await h.propose('add_experience', { title: 'CTO', company: 'Beta', startDate: '2025-01-01' });
    await expect(h.confirm(proposal.proposalId, 'cancel')).resolves.toEqual({
      proposalId: proposal.proposalId,
      status: 'cancelled',
      tool: 'add_experience',
      summary: 'Cancelled. Nothing changed.',
      result: {},
    });
    expect(body(await h.confirm(proposal.proposalId))).toEqual(expect.objectContaining({ statusCode: 409 }));
    expect(h.writes()).toBe(0);
  });

  it('returns 404 PROPOSAL_NOT_FOUND for an unknown id and for another member', async () => {
    const h = setup();
    expect(body(await h.confirm('ap_missing'))).toEqual(
      expect.objectContaining({ statusCode: 404, code: 'PROPOSAL_NOT_FOUND' })
    );
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    h.setCaller('member-2');
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 404, code: 'PROPOSAL_NOT_FOUND' })
    );
    expect(h.writes()).toBe(0);
  });

  it('returns 410 PROPOSAL_EXPIRED after 15 minutes', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    jest.spyOn(Date, 'now').mockReturnValue(NOW + 15 * 60 * 1000 + 1);
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 410, code: 'PROPOSAL_EXPIRED' })
    );
    expect(h.writes()).toBe(0);
  });

  it('returns 403 ACTION_NOT_ALLOWED when the member is no longer a team lead', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_team', { teamUid: 'team-led', shortDescription: 'New pitch' });
    h.leads.clear();
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 403, code: 'ACTION_NOT_ALLOWED' })
    );
    expect(h.teams.updateTeamProfileFields).not.toHaveBeenCalled();
  });

  it('LAB-3814: a team admin gets the card and saves it, and neither once the role is gone', async () => {
    const h = setup();
    h.leads.clear();
    h.admins.add('team-led');
    const args = { teamUid: 'team-led', shortDescription: 'New pitch' };
    const first = await h.propose('update_team', args);
    await h.confirm(first.proposal.proposalId);
    expect(h.teams.updateTeamProfileFields).toHaveBeenCalledTimes(1);

    const second = await h.propose('update_team', { ...args, shortDescription: 'Newer pitch' });
    h.admins.clear();
    expect(body(await h.confirm(second.proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 403, code: 'ACTION_NOT_ALLOWED' })
    );
    expect(h.teams.updateTeamProfileFields).toHaveBeenCalledTimes(1);
  });

  it('rechecks the lead role at confirm time: the tool never runs and the proposal stays open', async () => {
    // The update_team tool has its own lead check, so a 403 alone does not prove the C2 recheck. Without the
    // recheck, C2 claims the proposal and runs the tool, which refuses: `runs` gets update_team and the status is failed.
    const h = setup();
    const { proposal } = await h.propose('update_team', { teamUid: 'team-led', shortDescription: 'New pitch' });
    h.leads.clear();
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 403, code: 'ACTION_NOT_ALLOWED' })
    );
    expect(h.runs).toEqual([]);
    expect(h.stored(proposal.proposalId).status).toBe('open');
  });

  it.each([
    ['confirm first', ['confirm', 'cancel']],
    ['cancel first', ['cancel', 'confirm']],
  ])(
    'races Cancel against Confirm (%s): one wins, the tool runs at most once, the loser gets 409 with status',
    async (_n, order) => {
      const h = setup();
      const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
      const results = await Promise.all(order.map((decision) => h.confirm(proposal.proposalId, decision)));
      const winners = results.filter((result) => !(result instanceof Error));
      const losers = results.filter((result) => result instanceof Error);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(body(losers[0])).toEqual(
        expect.objectContaining({ statusCode: 409, code: 'PROPOSAL_CLOSED', status: winners[0].status })
      );
      expect(h.runs.length).toBeLessThanOrEqual(1);
      expect(h.members.updateMemberByUid).toHaveBeenCalledTimes(winners[0].status === 'done' ? 1 : 0);
      expect(h.stored(proposal.proposalId).status).toBe(winners[0].status);
    }
  );

  it('gives the stored status in the 409 body: done, cancelled or failed', async () => {
    const h = setup();
    const done = (await h.propose('update_my_profile', { bio: 'New bio' })).proposal;
    await h.confirm(done.proposalId);
    expect(body(await h.confirm(done.proposalId))).toEqual({
      statusCode: 409,
      code: 'PROPOSAL_CLOSED',
      message: 'The proposal is closed',
      status: 'done',
    });
    const cancelled = (await h.propose('update_my_profile', { bio: 'Other bio' })).proposal;
    await h.confirm(cancelled.proposalId, 'cancel');
    expect(body(await h.confirm(cancelled.proposalId, 'cancel'))).toEqual(
      expect.objectContaining({ statusCode: 409, status: 'cancelled' })
    );
    const failed = (await h.propose('update_my_profile', { skills: ['Nope'] })).proposal;
    await h.confirm(failed.proposalId);
    expect(body(await h.confirm(failed.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 409, status: 'failed' })
    );
  });

  it('gives status pending when another request holds the proposal and has not finished', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    // The other request claimed the proposal (deleted the open key) and its write still runs.
    for (const key of [...h.cache.data.keys()]) if (key.includes('proposal-open')) h.cache.data.delete(key);
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 409, code: 'PROPOSAL_CLOSED', status: 'pending' })
    );
    expect(h.runs).toEqual([]);
  });

  it('confirms a team change for a lead through the real update_team tool', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_team', { teamUid: 'team-led', shortDescription: 'New pitch' });
    const result = await h.confirm(proposal.proposalId);
    expect(result).toEqual(
      expect.objectContaining({ status: 'done', summary: 'Team Led is updated: Short description.' })
    );
    expect(h.teams.updateTeamProfileFields).toHaveBeenCalledWith(
      'team-led',
      { shortDescription: 'New pitch' },
      'ada@example.com'
    );
  });

  it('returns 422 ACTION_FAILED with the message when the tool refuses the values, and runs only once', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { skills: ['Nope'] });
    const error = await h.confirm(proposal.proposalId);
    expect(body(error)).toEqual(
      expect.objectContaining({
        statusCode: 422,
        code: 'ACTION_FAILED',
        message: expect.stringContaining('Unknown skills'),
      })
    );
    expect(body(await h.confirm(proposal.proposalId))).toEqual(expect.objectContaining({ statusCode: 409 }));
    expect(h.prisma.skill.findMany).toHaveBeenCalledTimes(1);
    expect(h.writes()).toBe(0);
  });

  it('returns 400 VALIDATION_ERROR for a bad body and 403 AGENT_NOT_ENABLED outside the gate', async () => {
    const h = setup();
    expect(body(await h.confirm('ap_1', 'maybe'))).toEqual(
      expect.objectContaining({ statusCode: 400, code: 'VALIDATION_ERROR' })
    );
    process.env.ENVIRONMENT = APP_ENV.PRODUCTION;
    expect(body(await h.confirm('ap_1'))).toEqual(
      expect.objectContaining({ statusCode: 403, code: 'AGENT_NOT_ENABLED' })
    );
    process.env.ENVIRONMENT = APP_ENV.DEV;
  });
});

describe('Admin MCP caps in the LabOS agent (LAB-3299)', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());

  it('drops the profile propose tools in C1 when an admin sets profile to read, and keeps the reads', async () => {
    const h = setup();
    h.setCaps({ ...ALL_WRITE, profile: 'read' });
    const names = Object.keys((await h.chat()).tools);
    expect(names).toEqual(expect.arrayContaining(['get_my_profile', 'list_my_experiences', 'update_team']));
    for (const name of ['update_my_profile', 'add_experience', 'update_experience']) {
      expect(names).not.toContain(name);
    }
  });

  it('returns 403 ACTION_NOT_ALLOWED in C2 when the admin caps changed after the proposal', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    h.setCaps({ ...ALL_WRITE, profile: 'read' });
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 403, code: 'ACTION_NOT_ALLOWED' })
    );
    expect(h.runs).toEqual([]);
    expect(h.writes()).toBe(0);
  });

  it('fails closed when the caps cannot be read: no LabOS tools in C1 (as on MCP) and 403 in C2', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    h.setCaps(new Error('db down'));
    // draft_intro (LAB-3300) is an agent tool, not an MCP tool, so the admin MCP caps do not apply to it.
    expect(Object.keys((await h.chat()).tools).filter((name) => name !== 'draft_intro')).toEqual([]);
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 403, code: 'ACTION_NOT_ALLOWED' })
    );
    expect(h.writes()).toBe(0);
  });

  it('keeps proposal keys under the environment prefix', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    expect([...h.cache.data.keys()].sort()).toEqual([
      `development:labos-agent:proposal-open:${proposal.proposalId}`,
      `development:labos-agent:proposal:${proposal.proposalId}`,
    ]);
  });
});

describe('C2 writes the card state into the saved thread (LAB-3457)', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());
  const SAVED = { ...VALID, persist: true };

  it('keeps the thread of a saved turn with the proposal, and C2 writes done with its summary', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' }, SAVED);
    expect(h.stored(proposal.proposalId).threadId).toBe('thread-1');
    await expect(h.confirm(proposal.proposalId)).resolves.toEqual(expect.objectContaining({ status: 'done' }));
    expect(h.threads.markProposal).toHaveBeenCalledWith(
      'thread-1',
      proposal.proposalId,
      'done',
      'Your profile is updated: Bio.'
    );
  });

  it('writes cancelled with the cancel summary', async () => {
    const h = setup();
    const { proposal } = await h.propose(
      'add_experience',
      { title: 'CTO', company: 'Beta', startDate: '2025-01-01' },
      SAVED
    );
    await h.confirm(proposal.proposalId, 'cancel');
    expect(h.threads.markProposal).toHaveBeenCalledWith(
      'thread-1',
      proposal.proposalId,
      'cancelled',
      'Cancelled. Nothing changed.'
    );
  });

  it('writes failed when the tool refuses the values', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { skills: ['Nope'] }, SAVED);
    await h.confirm(proposal.proposalId);
    expect(h.threads.markProposal).toHaveBeenCalledWith('thread-1', proposal.proposalId, 'failed', undefined);
  });

  it('keeps no thread and writes nothing for a turn that is not saved (as before LAB-3457)', async () => {
    const h = setup();
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' });
    expect(h.stored(proposal.proposalId)).not.toHaveProperty('threadId');
    await h.confirm(proposal.proposalId);
    expect(h.threads.markProposal).not.toHaveBeenCalled();
  });

  it('still returns the C2 result when the thread write fails', async () => {
    const h = setup();
    h.threads.markProposal.mockRejectedValue(new Error('mongo down'));
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { proposal } = await h.propose('update_my_profile', { bio: 'New bio' }, SAVED);
    await expect(h.confirm(proposal.proposalId)).resolves.toEqual(expect.objectContaining({ status: 'done' }));
  });
});

describe('LabOS agent job submission (LAB-3615 R5)', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());

  const JOB = {
    teamUid: 'team-other',
    roleTitle: 'Protocol Engineer',
    roleCategory: 'Engineering',
    descriptionHtml: '<p>Build things</p>',
  };

  it('shows team, title, category and description only, and writes nothing before confirm (R5, R5a)', async () => {
    const h = setup();
    const { text, proposal } = await h.propose('submit_job', JOB);
    expect(text).toContain('Nothing is saved yet');
    expect(proposal).toEqual(
      expect.objectContaining({
        tool: 'submit_job',
        title: 'Submit Protocol Engineer at Team Other for review',
        targetType: 'team',
        targetUid: 'team-other',
        changes: [
          { field: 'teamUid', label: 'Team', oldValue: null, newValue: 'Team Other' },
          { field: 'roleTitle', label: 'Title', oldValue: null, newValue: 'Protocol Engineer' },
          { field: 'roleCategory', label: 'Category', oldValue: null, newValue: 'Engineering' },
          { field: 'descriptionHtml', label: 'Description', oldValue: null, newValue: '<p>Build things</p>' },
        ],
      })
    );
    expect(h.writes()).toBe(0);
  });

  it('LAB-3697: says nothing new was saved when the same job is in review already', async () => {
    const h = setup();
    const { proposal } = await h.propose('submit_job', JOB);
    h.submissions.findSameInReview.mockResolvedValueOnce({ uid: 'sub-0', status: 'IN_REVIEW' });
    const done = await h.confirm(proposal.proposalId);
    expect(done.summary).toBe(
      'Protocol Engineer at Team Other was already submitted and is in review. Nothing new was saved.'
    );
    expect(h.submissions.create).not.toHaveBeenCalled();
  });

  it('LAB-3699: shows the work mode as the board names it', async () => {
    const h = setup();
    const { proposal } = await h.propose('submit_job', { ...JOB, workMode: 'hybrid' });
    expect(proposal.changes.find((change: any) => change.field === 'workMode')).toEqual(
      expect.objectContaining({ label: 'Work mode', newValue: 'Hybrid' })
    );
  });

  it('adds seniority, work mode, location and the apply link only when the member gave them (R5a)', async () => {
    const h = setup();
    const { proposal } = await h.propose('submit_job', {
      ...JOB,
      seniority: 'Senior (L4)',
      location: ['Remote'],
      applyUrl: '',
    });
    expect(proposal.changes.map((change: any) => change.label)).toEqual([
      'Team',
      'Title',
      'Category',
      'Description',
      'Seniority',
      'Location',
    ]);
    expect(proposal.changes.find((change: any) => change.field === 'location').newValue).toEqual(['Remote']);
  });

  it('confirm creates the job once through submit_job; cancel creates nothing (R5, R7)', async () => {
    const h = setup();
    const { proposal } = await h.propose('submit_job', JOB);
    await expect(h.confirm(proposal.proposalId)).resolves.toEqual(
      expect.objectContaining({
        status: 'done',
        tool: 'submit_job',
        summary:
          'Protocol Engineer at Team Other is submitted. It is in review and not on the Job Board until approved.',
        result: { submitted: true, job: expect.objectContaining({ status: 'IN_REVIEW' }) },
      })
    );
    expect(h.submissions.create).toHaveBeenCalledTimes(1);
    expect(h.submissions.create).toHaveBeenCalledWith('ada@example.com', JOB);

    const other = await h.propose('submit_job', JOB);
    await expect(h.confirm(other.proposal.proposalId, 'cancel')).resolves.toEqual(
      expect.objectContaining({ status: 'cancelled' })
    );
    expect(h.submissions.create).toHaveBeenCalledTimes(1);
  });

  it('names a missing title, category or description and makes no card (R5b)', async () => {
    const h = setup();
    const { text, proposal } = await h.propose('submit_job', { teamUid: 'team-led', roleTitle: 'Engineer' });
    expect(text).toContain('missing or invalid Category, Description');
    expect(proposal).toBeUndefined();
    const blank = await h.propose('submit_job', { ...JOB, roleTitle: '  ' });
    expect(blank.text).toContain('missing or invalid Title');
    expect(blank.proposal).toBeUndefined();
    expect(h.writes()).toBe(0);
  });

  it('uses the eligible primary team when none is named, and the confirm submits for it (R5c)', async () => {
    const h = setup();
    const { teamUid, ...noTeam } = JOB;
    const { proposal } = await h.propose('submit_job', { ...noTeam });
    expect(proposal).toEqual(
      expect.objectContaining({ targetUid: 'team-led', title: expect.stringContaining('Team Led') })
    );
    await h.confirm(proposal.proposalId);
    expect(h.submissions.create).toHaveBeenCalledWith('ada@example.com', { ...noTeam, teamUid: 'team-led' });
  });

  it('asks which team when there is no eligible primary team (R5c)', async () => {
    const h = setup();
    h.jobRules.primaryTeamUid = null;
    const { teamUid, ...noTeam } = JOB;
    const { text, proposal } = await h.propose('submit_job', { ...noTeam });
    expect(text).toContain('Ask the member which team');
    expect(text).toContain('Team Other (team-other)');
    expect(proposal).toBeUndefined();
  });

  it('refuses a member who cannot submit on the form, and confirm creates no job (R5d)', async () => {
    const h = setup();
    const refused = await h.propose('submit_job', { ...JOB, teamUid: 'team-x' });
    expect(refused.text).toContain('cannot submit a job for this team: Not a member of this team');
    expect(refused.proposal).toBeUndefined();

    // The rule changed after the card: the form check refuses at confirm.
    const { proposal } = await h.propose('submit_job', JOB);
    h.jobRules.allowed.delete('team-other');
    expect(body(await h.confirm(proposal.proposalId))).toEqual(
      expect.objectContaining({ statusCode: 403, code: 'ACTION_NOT_ALLOWED' })
    );
    expect(h.submissions.create).toHaveBeenCalledTimes(1);
    expect(h.stored(proposal.proposalId).status).toBe('failed');
  });

  it('has no submit_job card when an admin sets profile to read', async () => {
    const h = setup();
    h.setCaps({ ...ALL_WRITE, profile: 'read' });
    const { tools } = await h.chat();
    expect(tools.submit_job).toBeUndefined();
  });
});

describe('LabOS agent event submission (LAB-3620)', () => {
  const flag = process.env.EVENTS_LOCAL_SUBMIT_ENABLED;
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'true';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = flag;
  });

  const EVENT = {
    event_name: 'Lisbon Builders Night',
    start_date: '2027-07-24T18:00:00+01:00',
    end_date: '2027-07-24T21:00:00+01:00',
    timezone: 'Europe/Lisbon',
    format: 'IN_PERSON',
    tags: ['Networking Event'],
    host_team_uid: 'team-led',
  };

  it('shows the event on a card and writes nothing before confirm', async () => {
    const h = setup();
    const { text, proposal } = await h.propose('submit_event', {
      ...EVENT,
      co_hosts: [{ member_uid: 'member-2' }],
      city: 'Lisbon',
      country: 'Portugal',
    });
    expect(text).toContain('Nothing is saved yet');
    expect(proposal).toEqual(
      expect.objectContaining({
        tool: 'submit_event',
        title: 'Submit Lisbon Builders Night',
        targetType: 'member',
        targetUid: 'member-1',
      })
    );
    expect(proposal.changes.map((change: any) => [change.label, change.newValue])).toEqual([
      ['Name', 'Lisbon Builders Night'],
      ['Start', '2027-07-24T18:00:00+01:00'],
      ['End', '2027-07-24T21:00:00+01:00'],
      ['Time zone', 'Europe/Lisbon'],
      ['Format', 'In person'],
      ['Tags', ['Networking Event']],
      ['Host', 'Team Led'],
      ['Co-hosts', ['Grace Hopper']],
      ['Location', 'Lisbon, Portugal'],
    ]);
    expect(proposal.changes.every((change: any) => change.oldValue === null)).toBe(true);
    expect(h.writes()).toBe(0);
  });

  it('confirm creates the event once and says it waits for approval; cancel creates nothing', async () => {
    const h = setup();
    const { proposal } = await h.propose('submit_event', EVENT);
    await expect(h.confirm(proposal.proposalId)).resolves.toEqual(
      expect.objectContaining({
        status: 'done',
        tool: 'submit_event',
        summary:
          'Lisbon Builders Night is submitted. It waits for admin approval and shows in My Submissions with its status.',
        result: expect.objectContaining({ submitted: true, published: false }),
      })
    );
    expect(h.eventWrite.createEvent).toHaveBeenCalledTimes(1);
    expect(h.eventWrite.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Lisbon Builders Night',
        hostName: 'Team Led',
        hostLink: { kind: 'team', uid: 'team-led' },
      }),
      expect.objectContaining({ memberUid: 'member-1' })
    );

    const other = await h.propose('submit_event', EVENT);
    await expect(h.confirm(other.proposal.proposalId, 'cancel')).resolves.toEqual(
      expect.objectContaining({ status: 'cancelled' })
    );
    expect(h.eventWrite.createEvent).toHaveBeenCalledTimes(1);
  });

  it('says the event is published when the member has forum access', async () => {
    const h = setup();
    h.eventRules.forum = true;
    const { proposal } = await h.propose('submit_event', EVENT);
    const done = await h.confirm(proposal.proposalId);
    expect(done.summary).toBe('Lisbon Builders Night is submitted and published on LabOS.');
  });

  it('LAB-3687: says nothing new was saved when the same event is there already', async () => {
    const h = setup();
    const { proposal } = await h.propose('submit_event', EVENT);
    h.prisma.pLEvent.findMany.mockResolvedValueOnce([
      { uid: 'ev-0', status: 'PENDING', name: EVENT.event_name, hostName: 'Team Led', privateDetails: null },
    ]);
    const done = await h.confirm(proposal.proposalId);
    expect(done.summary).toBe('Lisbon Builders Night was already submitted. Nothing new was saved.');
    expect(h.eventWrite.createEvent).not.toHaveBeenCalled();
  });

  it('names a missing host and makes no card', async () => {
    const h = setup();
    const { host_team_uid, ...noHost } = EVENT;
    const { text, proposal } = await h.propose('submit_event', { ...noHost });
    expect(text).toContain('host_name: host_name is required');
    expect(text).toContain('(Host)');
    expect(proposal).toBeUndefined();
    expect(h.writes()).toBe(0);
  });

  it('names an end before the start with the form error and makes no card', async () => {
    const h = setup();
    const { text, proposal } = await h.propose('submit_event', { ...EVENT, end_date: '2027-07-24T17:00:00+01:00' });
    expect(text).toContain('end_date: end_date is before start_date');
    expect(proposal).toBeUndefined();
  });

  it('refuses the card when the events scope is read only, as MCP does', async () => {
    const h = setup();
    h.setCaps({ ...ALL_WRITE, events: 'read' });
    const turn = await h.chat();
    expect(turn.tools.submit_event).toBeUndefined();
  });
});
