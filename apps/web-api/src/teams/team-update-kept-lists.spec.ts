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

// Members first: the contract schemas import each other in a cycle.
import '../members/members.service';
import { ParticipantsReqValidationPipe } from '../pipes/participant-request-validation.pipe';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';
import { TeamRolesService } from '../team-roles/team-roles.service';

const AREA = { uid: 'fa-1', title: 'Digital Human Rights' };
const SUB_AREA = { uid: 'fa-2', title: 'Identity' };
const OTHER_AREA = { uid: 'fa-3', title: 'AI & Robotics' };
const SOURCE = { uid: 'ms-1', title: 'Venture Investment' };
const TAG = { uid: 'tag-1', title: 'AI' };
const TECH = { uid: 'tech-1', title: 'IPFS' };
const STAGE = { uid: 'fs-1', title: 'Seed' };

type Row = { focusAreaUid: string; ancestorAreaUid: string };
const row = (focusAreaUid: string, ancestorAreaUid = focusAreaUid): Row => ({ focusAreaUid, ancestorAreaUid });
/** SUB_AREA sits under AREA, so the team has a row for each ancestor of it. */
const STORED_AREAS = [row(AREA.uid), row(SUB_AREA.uid, AREA.uid), row(SUB_AREA.uid)];

const MEMBERS: Record<string, any> = {
  lead: { uid: 'lead', email: 'lead@example.com', isDirectoryAdmin: false, leadingTeams: ['team-1'] },
  admin: { uid: 'admin', email: 'admin@example.com', isDirectoryAdmin: true, leadingTeams: [] },
};

/** The real controller, validation pipe and service over one stored team. */
function setup() {
  const stored = { shortDescription: 'Short', focusAreas: [...STORED_AREAS] };
  const prisma: any = {
    team: {
      findUnique: jest.fn(async () => ({ uid: 'team-1', investorProfileId: null })),
      update: jest.fn(async ({ data }) => {
        if (data.shortDescription !== undefined) stored.shortDescription = data.shortDescription;
        stored.focusAreas.push(...(data.teamFocusAreas?.createMany?.data ?? []));
        return { uid: 'team-1' };
      }),
    },
    teamFocusArea: {
      deleteMany: jest.fn(async ({ where }) => {
        if (where.teamUid === 'team-1') stored.focusAreas = [];
      }),
    },
    focusAreaHierarchy: {
      findMany: jest.fn(async ({ where }) =>
        where.subFocusAreaUid.in.includes(SUB_AREA.uid)
          ? [{ subFocusAreaUid: SUB_AREA.uid, focusAreaUid: AREA.uid }]
          : []
      ),
    },
    teamMemberRole: {
      findMany: jest.fn(async () => [
        { memberUid: 'lead', teamLead: true, teamAdmin: false, endDate: null },
        { memberUid: 'colleague', teamLead: false, teamAdmin: false, endDate: null },
      ]),
      update: jest.fn(),
      createMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    teamAdminRequest: { findMany: jest.fn(async () => []) },
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn((run) => run(prisma)),
  };
  const teamsService: any = Object.create(TeamsService.prototype);
  Object.assign(teamsService, {
    prisma,
    logger: { info: jest.fn(), error: jest.fn() },
    membersService: {
      findMemberByEmail: async (email: string) => Object.values(MEMBERS).find((member) => member.email === email),
    },
    teamEnrichmentService: { handleUserFieldChange: jest.fn() },
    teamsHooksService: { postUpdateActions: jest.fn() },
    notificationService: { notifyForTeamEditApproval: jest.fn() },
    teamRoles: new TeamRolesService(prisma, { answered: jest.fn() } as any),
  });
  const controller: any = Object.create(TeamsController.prototype);
  Object.assign(controller, { teamsService, profileActivity: { teamEdited: jest.fn() } });
  const save = (who: string, newData: object) => {
    const body = { participantType: 'TEAM', referenceUid: 'team-1', uniqueIdentifier: 'Acme', newData };
    const sent = new ParticipantsReqValidationPipe().transform(JSON.parse(JSON.stringify(body)), { type: 'body' });
    return controller.updateOne('team-1', sent, { userEmail: MEMBERS[who].email });
  };
  return { stored, save };
}

/**
 * The team as the team page holds it: `getTeam` in the frontend's services/teams.service.ts. The focus areas are under
 * `teamFocusAreas`. Every team page form sends this whole object with its own fields on top (`useOnSubmit.ts` in
 * components/page/team-details/hooks).
 */
const TEAM_PAGE_TEAM = {
  id: 'team-1',
  name: 'Acme',
  logo: 'https://example.com/l.png',
  logoUid: 'logo-1',
  shortDescription: 'Short',
  website: 'https://example.com',
  contactMethod: 'team@example.com',
  jobReferEmail: null,
  membershipSources: [SOURCE],
  longDescription: '<p>Long</p>',
  technologies: [TECH],
  industryTags: [TAG],
  fundingStage: STAGE,
  teamFocusAreas: [AREA, SUB_AREA],
  asks: [],
  investorProfile: null,
  isFund: false,
  locations: [],
  status: 'ACTIVE',
  accessLevel: 'L1',
  communityAffiliations: [],
};

const role = { teamUid: 'team-1', memberUid: 'm-2', role: 'Contributor', teamLead: false, mainTeam: false };

/** What each form under components/page/team-details in the frontend adds to `TEAM_PAGE_TEAM`. */
const TEAM_PAGE_FORMS: [string, object][] = [
  // TeamDetails/components/EditTeamDetailsForm/EditTeamDetailsForm.tsx
  ['Edit team details', { longDescription: '<p>Long</p>', dateFounded: null, teamSize: null, location: null }],
  // TeamContactInfo/components/TeamContactInfoEdit/TeamContactInfoEdit.tsx
  ['Contact details', { website: 'https://example.com', contactMethod: 'team@example.com', telegramHandler: '' }],
  // TeamMembers: TeamMembersAdd.tsx and TeamMembersEditMember.tsx
  ['Add member', { teamMemberRoles: [{ ...role, status: 'Add' }] }],
  ['Edit member', { teamMemberRoles: [{ ...role, memberUid: 'colleague', status: 'Update' }] }],
  ['Remove member', { teamMemberRoles: [{ ...role, status: 'Delete' }] }],
  // TeamsTagsListSection/components/TeamsTagsListSectionEdit/TeamsTagsListSectionEdit.tsx
  ['Community affiliations', { communityAffiliations: [] }],
  ['Membership source', { membershipSources: [SOURCE] }],
];

/** Settings > manage teams: components/page/settings/manage-teams.tsx, which renames `teamFocusAreas`. */
const MANAGE_TEAMS_FORM = {
  name: 'Acme',
  shortDescription: 'Short',
  longDescription: '<p>Long</p>',
  contactMethod: 'team@example.com',
  jobReferEmail: '',
  website: 'https://example.com',
  linkedinHandler: '',
  twitterHandler: '',
  telegramHandler: '',
  blog: '',
  plnFriend: false,
  isFund: false,
  fundingStage: STAGE,
  technologies: [TECH],
  membershipSources: [SOURCE],
  industryTags: [TAG],
  focusAreas: [AREA, SUB_AREA],
  teamMemberRoles: [],
  logoUid: 'logo-1',
  logoUrl: 'https://example.com/l.png',
};

describe.each(['lead', 'admin'])('focus areas when a team %s saves the team (LAB-3770)', (who) => {
  it.each(TEAM_PAGE_FORMS)('the team page form "%s" keeps them', async (_, form) => {
    const { save, stored } = setup();
    await save(who, { ...TEAM_PAGE_TEAM, ...form, shortDescription: 'Edited' });
    expect(stored).toEqual({ shortDescription: 'Edited', focusAreas: STORED_AREAS });
  });

  it.each([
    ['null', null],
    ['a string', AREA.uid],
    ['an object', AREA],
  ])('a request with %s instead of a list keeps them', async (_, focusAreas) => {
    const { save, stored } = setup();
    await save(who, { ...TEAM_PAGE_TEAM, focusAreas, shortDescription: 'Edited' });
    expect(stored).toEqual({ shortDescription: 'Edited', focusAreas: STORED_AREAS });
  });

  // The Focus Areas form: TeamFocusAreas/components/TeamFocusAreasEdit/TeamFocusAreasEdit.tsx
  it.each([
    ['the Focus Areas form', TEAM_PAGE_TEAM],
    ['Settings > manage teams', MANAGE_TEAMS_FORM],
  ])('%s replaces them, and removes them all with an empty list', async (_, form) => {
    const replaced = setup();
    await replaced.save(who, { ...form, focusAreas: [OTHER_AREA] });
    expect(replaced.stored.focusAreas).toEqual([row(OTHER_AREA.uid)]);

    const cleared = setup();
    await cleared.save(who, { ...form, focusAreas: [] });
    expect(cleared.stored.focusAreas).toEqual([]);
  });

  it('Settings > manage teams keeps them when the lead changes another field', async () => {
    const { save, stored } = setup();
    await save(who, { ...MANAGE_TEAMS_FORM, shortDescription: 'Edited' });
    expect(stored.shortDescription).toBe('Edited');
    expect(new Set(stored.focusAreas)).toEqual(new Set(STORED_AREAS));
  });
});
