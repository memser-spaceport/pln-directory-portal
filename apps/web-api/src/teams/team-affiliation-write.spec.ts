// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse;
// stub the module boundary, same pattern as teams-roster-authz.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
// cheerio and open-graph-scraper load undici, which needs web globals the jest node environment lacks.
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

import { ForbiddenException } from '@nestjs/common';
// Members first: the contract schemas import each other in a cycle.
import { MembersService } from '../members/members.service';
import { ADMIN_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { directoryCoverageTools } from '../mcp/mcp-directory-coverage-tools';
import type { ParticipantsRequestController as RequestController } from '../participants-request/participants-request.controller';
import { ParticipantsRequestService } from '../participants-request/participants-request.service';
import { ParticipantsReqValidationPipe } from '../pipes/participant-request-validation.pipe';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from './team-affiliation.constants';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';

// The controller's decorator metadata names the global `Request`, which the jest node environment lacks.
(global as any).Request = (global as any).Request ?? class {};
const { ParticipantsRequestController } = jest.requireActual<{
  ParticipantsRequestController: typeof RequestController;
}>('../participants-request/participants-request.controller');

const PORTFOLIO = { uid: 'ca-portfolio', title: PL_PORTFOLIO_COMMUNITY_AFFILIATION };
const DESCI = { uid: 'ca-desci', title: 'DeSci Community' };
const AFFILIATIONS = [PORTFOLIO, DESCI];
const TAG = { uid: 'tag-1', title: 'AI' };

const approved = { memberApproval: { state: 'APPROVED' }, effectivePermissionCodes: [], teamMemberRoles: [] };
const MEMBERS: Record<string, any> = {
  'member@example.com': { uid: 'member', email: 'member@example.com', isDirectoryAdmin: false, leadingTeams: [] },
  'lead@example.com': { uid: 'lead', email: 'lead@example.com', isDirectoryAdmin: false, leadingTeams: ['team-1'] },
  'admin@example.com': { uid: 'admin', email: 'admin@example.com', isDirectoryAdmin: true, leadingTeams: [] },
};
for (const member of Object.values(MEMBERS)) Object.assign(member, approved);

/** Applies a Prisma to-many write (`connect` / `set`; undefined leaves the list alone) to the stored uids. */
function applyList(stored: string[], write?: { connect?: { uid: string }[]; set?: { uid: string }[] }): string[] {
  if (!write) return stored;
  if (write.set) return write.set.map(({ uid }) => uid);
  return [...stored, ...(write.connect ?? []).map(({ uid }) => uid)];
}

/** The real controllers and services over one small team table. */
function setup() {
  const teams: Record<string, any> = {
    'team-1': { uid: 'team-1', name: 'Acme', communityAffiliations: [DESCI.uid], industryTags: [] },
  };
  const roles: any[] = [{ teamUid: 'team-1', memberUid: 'lead', teamLead: true, endDate: null }];
  const save = (row: any, data: any) => {
    const { communityAffiliations, industryTags, ...columns } = data;
    for (const [key, value] of Object.entries(columns)) if (value !== undefined) row[key] = value;
    row.communityAffiliations = applyList(row.communityAffiliations, communityAffiliations);
    row.industryTags = applyList(row.industryTags, industryTags);
    return row;
  };
  const prisma: any = {
    team: {
      create: jest.fn(async ({ data }) => {
        teams['team-new'] = save({ uid: 'team-new', communityAffiliations: [], industryTags: [] }, data);
        return teams['team-new'];
      }),
      update: jest.fn(async ({ where, data }) => save(teams[where.uid], data)),
      findUnique: jest.fn(async ({ where }) => teams[where.uid] ?? null),
    },
    teamMemberRole: { create: jest.fn(async ({ data }) => roles.push({ endDate: null, ...data })) },
    communityAffiliation: {
      findMany: jest.fn(async ({ where }) =>
        AFFILIATIONS.filter(({ title }) => where.OR.some((or: any) => or.title.equals === title))
      ),
    },
    $transaction: jest.fn((run) => run(prisma)),
  };
  const membersService: any = {
    findMemberByEmail: jest.fn(async (email: string) => MEMBERS[email] ?? null),
    findMemberByUid: jest.fn(async (uid: string) => Object.values(MEMBERS).find((member) => member.uid === uid)),
  };
  const logger = { info: jest.fn(), error: jest.fn() };
  const enrichment = { handleUserFieldChange: jest.fn(), markTeamForEnrichment: jest.fn() };

  const teamsService: any = Object.create(TeamsService.prototype);
  Object.assign(teamsService, {
    prisma,
    logger,
    membersService,
    teamEnrichmentService: enrichment,
    teamsHooksService: { postCreateActions: jest.fn(), postUpdateActions: jest.fn() },
    notificationService: { notifyForTeamEditApproval: jest.fn() },
    updateTeamWithFocusAreas: jest.fn().mockResolvedValue(undefined),
    findTeamByName: jest.fn().mockResolvedValue(null),
    isMemberTeamLead: jest.fn(async (teamUid, memberUid) =>
      roles.some((role) => role.teamUid === teamUid && role.memberUid === memberUid && role.teamLead)
    ),
  });
  const participants: any = Object.create(ParticipantsRequestService.prototype);
  Object.assign(participants, { logger, membersService, teamsService, teamEnrichmentService: enrichment });

  const pipe = new ParticipantsReqValidationPipe();
  const throughPipe = (body: unknown) => pipe.transform(JSON.parse(JSON.stringify(body)), { type: 'body' });
  const requests = new ParticipantsRequestController(participants, membersService);
  const teamsController: any = Object.create(TeamsController.prototype);
  Object.assign(teamsController, { teamsService, profileActivity: { teamEdited: jest.fn() } });
  const tools = directoryCoverageTools({ teams: teamsService, members: membersService, prisma, participants } as any);

  return {
    teams,
    roles,
    teamsService,
    create: (userEmail: string | undefined, newData: object, rest: object = {}) =>
      requests.addRequest(
        throughPipe({
          participantType: 'TEAM',
          status: 'PENDING',
          requesterEmailId: userEmail ?? 'member@example.com',
          uniqueIdentifier: 'New team',
          newData: { ...CREATE_FORM, ...newData },
          ...rest,
        }),
        { userEmail } as any
      ),
    edit: (userEmail: string, newData: object, rest: object = {}) =>
      teamsController.updateOne(
        'team-1',
        throughPipe({
          participantType: 'TEAM',
          referenceUid: 'team-1',
          uniqueIdentifier: 'Acme',
          newData: { ...CREATE_FORM, name: 'Acme', ...newData },
          ...rest,
        }),
        { userEmail }
      ),
    tool: (name: string, memberUid: string, args: object) => {
      const member = Object.values(MEMBERS).find(({ uid }) => uid === memberUid);
      const permissions = new Set(member.isDirectoryAdmin ? [ADMIN_PERMISSIONS.DIRECTORY_FULL] : []);
      const found: any = tools.find((tool) => tool.name === name);
      return found.execute({ memberUid, email: member.email, permissions } as any, args as any);
    },
  };
}

/** What the team forms send next to the affiliations. */
const CREATE_FORM = {
  name: 'New team',
  shortDescription: 'Short',
  longDescription: 'Long',
  contactMethod: 'team@example.com',
  website: 'https://example.com',
  fundingStage: { uid: 'fs-1', title: 'Seed' },
  industryTags: [TAG],
  membershipSources: [],
  technologies: [],
};

describe('community affiliations — creating a team', () => {
  it.each([
    ['objects', [PORTFOLIO, DESCI]],
    ['uids', [PORTFOLIO.uid]],
  ])('leaves a team created by a member without affiliations (%s in the request)', async (_, value) => {
    const { create, teams } = setup();

    await expect(create('member@example.com', { communityAffiliations: value })).resolves.toEqual({
      type: 'TEAM',
      uid: 'team-new',
    });

    expect(teams['team-new'].communityAffiliations).toEqual([]);
    expect(teams['team-new']).toMatchObject({
      name: 'New team',
      shortDescription: 'Short',
      website: 'https://example.com',
      industryTags: [TAG.uid],
      accessLevel: 'L1',
    });
  });

  it('goes by the signed-in member, not by an email in the request', async () => {
    const { create, teams } = setup();
    await create(
      'member@example.com',
      { communityAffiliations: [PORTFOLIO], requestorEmail: 'admin@example.com', isDirectoryAdmin: true },
      { requesterEmailId: 'admin@example.com', isDirectoryAdmin: true }
    );
    expect(teams['team-new'].communityAffiliations).toEqual([]);
  });

  it('treats an unknown requester as not an admin', async () => {
    const { create, teams } = setup();
    await create('nobody@example.com', { communityAffiliations: [PORTFOLIO] });
    expect(teams['team-new'].communityAffiliations).toEqual([]);
  });

  it('keeps the affiliations a Directory Admin sets', async () => {
    const { create, teams } = setup();
    await create('admin@example.com', { communityAffiliations: [PORTFOLIO, DESCI] });
    expect(teams['team-new'].communityAffiliations).toEqual([PORTFOLIO.uid, DESCI.uid]);
  });
});

describe('community affiliations — editing a team', () => {
  it.each([
    ['other affiliations', { communityAffiliations: [PORTFOLIO] }],
    ['an empty list', { communityAffiliations: [] }],
    ['no affiliations field', {}],
  ])('keeps the stored affiliations when a lead sends %s', async (_, sent) => {
    const { edit, teams } = setup();
    await edit('lead@example.com', { ...sent, shortDescription: 'Edited' });

    expect(teams['team-1'].communityAffiliations).toEqual([DESCI.uid]);
    expect(teams['team-1']).toMatchObject({ shortDescription: 'Edited', industryTags: [TAG.uid] });
  });

  it('goes by the signed-in member, not by an email in the request', async () => {
    const { edit, teams } = setup();
    await edit(
      'lead@example.com',
      { communityAffiliations: [PORTFOLIO], requestorEmail: 'admin@example.com' },
      { requesterEmailId: 'admin@example.com' }
    );
    expect(teams['team-1'].communityAffiliations).toEqual([DESCI.uid]);
  });

  it.each([
    ['replaces', [PORTFOLIO], [PORTFOLIO.uid]],
    ['clears', [], []],
  ])('a Directory Admin %s the affiliations', async (_, sent, stored) => {
    const { edit, teams } = setup();
    await edit('admin@example.com', { communityAffiliations: sent });
    expect(teams['team-1'].communityAffiliations).toEqual(stored);
  });

  it.each([
    ['without the affiliations field', {}],
    ['with null instead of a list', { communityAffiliations: null }],
  ])('keeps the stored affiliations when a Directory Admin saves %s', async (_, sent) => {
    const { edit, teams } = setup();
    await edit('admin@example.com', { ...sent, shortDescription: 'Edited' });

    expect(teams['team-1'].communityAffiliations).toEqual([DESCI.uid]);
    expect(teams['team-1']).toMatchObject({ shortDescription: 'Edited', industryTags: [TAG.uid] });
  });

  it('the team self-update keeps the affiliations', async () => {
    const { teamsService, teams } = setup();
    const tx = teamsService.prisma;
    tx.teamMemberRole.updateMany = jest.fn();
    tx.teamMemberRole.findUnique = jest.fn().mockResolvedValue({ teamLead: true });
    const body: any = { website: 'https://new.example.com', communityAffiliations: [PORTFOLIO] };
    await teamsService.updateTeamMemberRoleAndInvestorProfile('team-1', body, 'lead@example.com');
    expect(teams['team-1']).toMatchObject({
      website: 'https://new.example.com',
      communityAffiliations: [DESCI.uid],
    });
  });
});

describe('community affiliations — MCP tools', () => {
  it('update_team_communities refuses a team lead and changes nothing', async () => {
    const { tool, teams } = setup();
    await expect(
      tool('update_team_communities', 'lead', { teamUid: 'team-1', communities: [PORTFOLIO.title] })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(teams['team-1'].communityAffiliations).toEqual([DESCI.uid]);
  });

  it('update_team_communities works for a Directory Admin', async () => {
    const { tool, teams } = setup();
    await tool('update_team_communities', 'admin', { teamUid: 'team-1', communities: [PORTFOLIO.title] });
    expect(teams['team-1'].communityAffiliations).toEqual([PORTFOLIO.uid]);
  });

  it('create_team makes a team without affiliations', async () => {
    const { tool, teams } = setup();
    await tool('create_team', 'member', { name: 'New team' });
    expect(teams['team-new']).toMatchObject({ name: 'New team', communityAffiliations: [] });
  });
});

describe('community affiliations — sign-up with a new team', () => {
  it('takes only the name and website of the new team', async () => {
    const tx = {
      member: { update: jest.fn() },
      team: { create: jest.fn().mockResolvedValue({ uid: 'team-new' }) },
      teamMemberRole: { upsert: jest.fn() },
    };
    const members: any = Object.create(MembersService.prototype);
    Object.assign(members, {
      logger: { info: jest.fn() },
      prisma: { $transaction: (run: any) => run(tx) },
      createMemberFromSignUpData: jest.fn().mockResolvedValue({ uid: 'm1' }),
      attachProjectTx: jest.fn(),
    });
    const participants: any = Object.create(ParticipantsRequestService.prototype);
    Object.assign(participants, {
      logger: { info: jest.fn() },
      membersService: members,
      memberSignUpNotifications: { notifySignUp: jest.fn() },
    });

    await new ParticipantsRequestController(participants, members).createMemberParticipantRequest({
      newData: { name: 'Jane', email: 'jane@example.com' },
      isTeamNew: true,
      team: { name: 'New team', website: 'https://example.com', communityAffiliations: [PORTFOLIO] },
      communityAffiliations: [PORTFOLIO],
    });

    expect(tx.team.create.mock.calls[0][0].data).toEqual({
      name: 'New team',
      website: 'https://example.com',
      accessLevel: 'L0',
    });
  });
});
