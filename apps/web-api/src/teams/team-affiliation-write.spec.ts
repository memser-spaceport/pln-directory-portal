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
import {
  ADMIN_PERMISSIONS,
  TEAM_MEMBERSHIP_PERMISSIONS,
  TEAM_PERMISSIONS,
} from '../access-control-v2/access-control-v2.constants';
import { directoryCoverageTools } from '../mcp/mcp-directory-coverage-tools';
import type { ParticipantsRequestController as RequestController } from '../participants-request/participants-request.controller';
import { ParticipantsRequestService } from '../participants-request/participants-request.service';
import { ParticipantsReqValidationPipe } from '../pipes/participant-request-validation.pipe';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from './team-affiliation.constants';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';
import { TeamRolesService } from '../team-roles/team-roles.service';

// The controller's decorator metadata names the global `Request`, which the jest node environment lacks.
(global as any).Request = (global as any).Request ?? class {};
const { ParticipantsRequestController } = jest.requireActual<{
  ParticipantsRequestController: typeof RequestController;
}>('../participants-request/participants-request.controller');

const PORTFOLIO = { uid: 'ca-portfolio', title: PL_PORTFOLIO_COMMUNITY_AFFILIATION };
const DESCI = { uid: 'ca-desci', title: 'DeSci Community' };
const AFFILIATIONS = [PORTFOLIO, DESCI];
const TAG = { uid: 'tag-1', title: 'AI' };
const SOURCE = { uid: 'ms-1', title: 'Venture Investment' };
const AREA = { uid: 'fa-1', title: 'Digital Human Rights' };
const SUB_AREA = { uid: 'fa-2', title: 'Identity' };
const OTHER_SOURCE = { uid: 'ms-2', title: 'PLVS' };

const approved = { memberApproval: { state: 'APPROVED' }, effectivePermissionCodes: [], teamMemberRoles: [] };
const MEMBERS: Record<string, any> = {
  'member@example.com': { uid: 'member', email: 'member@example.com', isDirectoryAdmin: false, leadingTeams: [] },
  'lead@example.com': { uid: 'lead', email: 'lead@example.com', isDirectoryAdmin: false, leadingTeams: ['team-1'] },
  'admin@example.com': { uid: 'admin', email: 'admin@example.com', isDirectoryAdmin: true, leadingTeams: [] },
};
for (const member of Object.values(MEMBERS)) Object.assign(member, approved);
// Two more leads of the same team. The frontend shows the membership sources field to the first one only.
MEMBERS['priority@example.com'] = {
  ...MEMBERS['lead@example.com'],
  uid: 'priority',
  email: 'priority@example.com',
  effectivePermissionCodes: [TEAM_PERMISSIONS.PRIORITY_READ],
};
MEMBERS['other@example.com'] = {
  ...MEMBERS['lead@example.com'],
  uid: 'other',
  email: 'other@example.com',
  effectivePermissionCodes: [
    TEAM_PERMISSIONS.SEARCH_READ,
    TEAM_MEMBERSHIP_PERMISSIONS.SOURCE_READ,
    TEAM_MEMBERSHIP_PERMISSIONS.SOURCE_READ_LEGACY,
  ],
};

/** Applies a Prisma to-many write (`connect` / `set`; undefined leaves the list alone) to the stored uids. */
function applyList(stored: string[], write?: { connect?: { uid: string }[]; set?: { uid: string }[] }): string[] {
  if (!write) return stored;
  if (write.set) return write.set.map(({ uid }) => uid);
  return [...stored, ...(write.connect ?? []).map(({ uid }) => uid)];
}

/** The real controllers and services over one small team table. */
function setup() {
  const teams: Record<string, any> = {
    'team-1': {
      uid: 'team-1',
      name: 'Acme',
      communityAffiliations: [DESCI.uid],
      membershipSources: [SOURCE.uid],
      industryTags: [],
    },
  };
  const roles: any[] = [{ teamUid: 'team-1', memberUid: 'lead', teamLead: true, endDate: null }];
  const save = (row: any, data: any) => {
    const { communityAffiliations, membershipSources, industryTags, ...columns } = data;
    for (const [key, value] of Object.entries(columns)) if (value !== undefined) row[key] = value;
    row.communityAffiliations = applyList(row.communityAffiliations, communityAffiliations);
    row.membershipSources = applyList(row.membershipSources, membershipSources);
    row.industryTags = applyList(row.industryTags, industryTags);
    return row;
  };
  const prisma: any = {
    team: {
      create: jest.fn(async ({ data }) => {
        teams['team-new'] = save(
          { uid: 'team-new', communityAffiliations: [], membershipSources: [], industryTags: [] },
          data
        );
        return teams['team-new'];
      }),
      update: jest.fn(async ({ where, data }) => save(teams[where.uid], data)),
      findUnique: jest.fn(async ({ where }) => teams[where.uid] ?? null),
    },
    // SUB_AREA sits under AREA.
    focusAreaHierarchy: {
      findMany: jest.fn(async ({ where }) =>
        where.subFocusAreaUid.in.includes(SUB_AREA.uid)
          ? [{ subFocusAreaUid: SUB_AREA.uid, focusAreaUid: AREA.uid }]
          : []
      ),
    },
    teamMemberRole: { create: jest.fn(async ({ data }) => roles.push({ endDate: null, ...data })) },
    communityAffiliation: {
      findMany: jest.fn(async ({ where }) =>
        AFFILIATIONS.filter(({ title }) => where.OR.some((or: any) => or.title.equals === title))
      ),
    },
    $transaction: jest.fn((run) => run(prisma)),
    $queryRaw: jest.fn(async () => []),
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
    teamRoles: new TeamRolesService(prisma, { answered: jest.fn() } as any),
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
    membersService,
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

describe('fields only a Directory Admin sets — creating a team (LAB-3818)', () => {
  const FIELDS = { status: 'INACTIVE', plnFriend: true, airtableRecId: 'rec1' };

  it.each(['member@example.com', 'nobody@example.com'])('%s creates the team without them', async (email) => {
    const { create, teams } = setup();
    await create(email, { ...FIELDS, tier: 4, priority: 1, jobReferEmail: 'jobs@example.com' });
    const created = teams['team-new'];
    expect([created.status, created.plnFriend, created.airtableRecId]).toEqual([undefined, undefined, undefined]);
    // Every new team starts without a priority.
    expect(created).toMatchObject({ tier: -1, priority: 99, name: 'New team', shortDescription: 'Short' });
    expect(created.jobReferEmail).toBe('jobs@example.com');
  });

  it('a Directory Admin creates it with them', async () => {
    const { create, teams } = setup();
    await create('admin@example.com', FIELDS);
    expect(teams['team-new']).toMatchObject(FIELDS);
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

describe('membership sources — creating a team (LAB-3771)', () => {
  it.each(['member@example.com', 'other@example.com', 'nobody@example.com'])(
    'leaves a team created by %s without sources',
    async (email) => {
      const { create, teams } = setup();
      await create(email, { membershipSources: [SOURCE, OTHER_SOURCE] });
      expect(teams['team-new']).toMatchObject({ name: 'New team', industryTags: [TAG.uid], membershipSources: [] });
    }
  );

  it.each(['admin@example.com', 'priority@example.com'])('saves the sources %s sets', async (email) => {
    const { create, teams } = setup();
    await create(email, { membershipSources: [SOURCE, OTHER_SOURCE] });
    expect(teams['team-new'].membershipSources).toEqual([SOURCE.uid, OTHER_SOURCE.uid]);
  });
});

describe('membership sources — editing a team (LAB-3771)', () => {
  // Settings > manage teams sends an empty list for a lead who does not see the field.
  it.each([
    ['lead@example.com', 'an empty list', []],
    ['lead@example.com', 'other sources', [OTHER_SOURCE]],
    ['other@example.com', 'an empty list', []],
    ['other@example.com', 'other sources', [OTHER_SOURCE]],
  ])('keeps the stored sources when %s sends %s', async (email, _, membershipSources) => {
    const { edit, teams } = setup();
    await edit(email, { membershipSources, shortDescription: 'Edited' });
    expect(teams['team-1']).toMatchObject({
      shortDescription: 'Edited',
      industryTags: [TAG.uid],
      membershipSources: [SOURCE.uid],
    });
  });

  describe.each(['admin@example.com', 'priority@example.com'])('by %s', (email) => {
    it.each([
      ['a list replaces them', [OTHER_SOURCE], [OTHER_SOURCE.uid]],
      ['an empty list removes them all', [], []],
      ['null keeps them', null, [SOURCE.uid]],
      ['a missing field keeps them', undefined, [SOURCE.uid]],
    ])('%s', async (_, membershipSources, stored) => {
      const { edit, teams } = setup();
      await edit(email, { membershipSources, shortDescription: 'Edited' });
      expect(teams['team-1']).toMatchObject({ shortDescription: 'Edited', membershipSources: stored });
    });
  });

  it('team.priority.read does not let a lead set community affiliations', async () => {
    const { edit, teams } = setup();
    await edit('priority@example.com', { communityAffiliations: [PORTFOLIO] });
    expect(teams['team-1'].communityAffiliations).toEqual([DESCI.uid]);
  });
});

describe('membership sources — whose permission counts (LAB-3771)', () => {
  const claim = {
    requestorEmail: 'admin@example.com',
    isDirectoryAdmin: true,
    effectivePermissionCodes: [TEAM_PERMISSIONS.PRIORITY_READ],
    effectivePermissions: [{ code: TEAM_PERMISSIONS.PRIORITY_READ }],
    permissions: [TEAM_PERMISSIONS.PRIORITY_READ],
  };

  it('ignores a permission claimed in the request', async () => {
    const { create, edit, teams } = setup();
    const rest = { ...claim, requesterEmailId: 'admin@example.com' };
    await create('member@example.com', { ...claim, membershipSources: [SOURCE] }, rest);
    await edit('lead@example.com', { ...claim, membershipSources: [OTHER_SOURCE] }, rest);
    expect(teams['team-new'].membershipSources).toEqual([]);
    expect(teams['team-1'].membershipSources).toEqual([SOURCE.uid]);
  });

  /** A `Member` row as `MembersService.findMemberByEmail` selects it, with one permission from an access policy. */
  const memberRow = (code: string) => ({
    uid: 'row',
    email: 'row@example.com',
    memberApproval: { state: 'APPROVED' },
    memberRoles: [],
    roleAssignments: [],
    policyAssignmentsV2: [{ policy: { code: 'p', policyPermissions: [{ permission: { code } }] } }],
    memberPermissionsV2: [],
    teamMemberRoles: [{ teamUid: 'team-1', teamLead: true }],
  });

  it.each([
    [TEAM_PERMISSIONS.PRIORITY_READ, [OTHER_SOURCE.uid], [OTHER_SOURCE.uid]],
    [TEAM_PERMISSIONS.SEARCH_READ, [], [SOURCE.uid]],
  ])('reads %s from the access policies of the signed-in member', async (code, created, edited) => {
    const { create, edit, teams, membersService } = setup();
    const real: any = Object.create(MembersService.prototype);
    real.prisma = {
      member: {
        findUnique: async ({ where }: any) => (where.email === 'row@example.com' ? memberRow(code) : null),
      },
    };
    membersService.findMemberByEmail.mockImplementation((email: string) => real.findMemberByEmail(email));

    await create('row@example.com', { membershipSources: [OTHER_SOURCE] });
    await edit('row@example.com', { membershipSources: [OTHER_SOURCE] });
    expect(teams['team-new'].membershipSources).toEqual(created);
    expect(teams['team-1'].membershipSources).toEqual(edited);
  });
});

describe('membership sources — MCP tool', () => {
  it.each(['lead', 'priority'])('update_team_membership_sources refuses the %s and changes nothing', async (who) => {
    const { tool, teams } = setup();
    await expect(
      tool('update_team_membership_sources', who, { teamUid: 'team-1', membershipSources: [] })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(teams['team-1'].membershipSources).toEqual([SOURCE.uid]);
  });
});

describe('focus areas — creating a team (LAB-3771)', () => {
  const rows = [
    { focusAreaUid: SUB_AREA.uid, ancestorAreaUid: AREA.uid },
    { focusAreaUid: SUB_AREA.uid, ancestorAreaUid: SUB_AREA.uid },
  ];

  it.each(['focusAreas', 'teamFocusAreas'])('saves the areas sent as %s, with their ancestors', async (field) => {
    const { create, teams } = setup();
    await create('member@example.com', { [field]: [SUB_AREA] });
    expect(teams['team-new']).toMatchObject({ name: 'New team', teamFocusAreas: { createMany: { data: rows } } });
  });

  it('saves the focusAreas list when teamFocusAreas holds another one', async () => {
    const { create, teams } = setup();
    await create('member@example.com', { focusAreas: [SUB_AREA], teamFocusAreas: [AREA] });
    expect(teams['team-new'].teamFocusAreas.createMany.data).toEqual(rows);
  });

  it.each([
    ['an empty list', { focusAreas: [], teamFocusAreas: [] }],
    ['null', { focusAreas: null }],
    ['a string', { focusAreas: SUB_AREA.uid }],
    ['no field', {}],
  ])('creates the team without areas when the request has %s', async (_, sent) => {
    const { create, teams } = setup();
    await create('member@example.com', sent);
    expect(teams['team-new']).toMatchObject({ name: 'New team', industryTags: [TAG.uid] });
    expect(teams['team-new'].teamFocusAreas?.createMany).toBeUndefined();
  });

  it('still refuses an investor profile from a member without the permission for it', async () => {
    const { create } = setup();
    await expect(
      create('member@example.com', { focusAreas: [SUB_AREA], investorProfile: { typicalCheckSize: 1 } })
    ).rejects.toBeInstanceOf(ForbiddenException);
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
      createSignUpMember: jest.fn().mockResolvedValue({ uid: 'm1' }),
      membersHooksService: { postCreateActions: jest.fn() },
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
