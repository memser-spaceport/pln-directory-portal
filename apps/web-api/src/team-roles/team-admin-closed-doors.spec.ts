// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse; stub the module boundary.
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
import { MembersService } from '../members/members.service';
import { AuthService } from '../auth/auth.service';
import { ArticleCommentsService } from '../articles/article-comments.service';
import { candidatesPageRoleWhere } from '../candidate-pool/candidates-launch-audience';
import { JobMatchService } from '../job-match/job-match.service';
import { SuggestedCandidatesEmailService } from '../job-match/suggested-candidates-email.service';
import { JobOpeningsApplicationService } from '../job-openings/job-openings-application.service';
import { emailPreferenceTools } from '../mcp/mcp-member-action-tools';
import { MemberCvImportsService } from '../member-cv-imports/member-cv-imports.service';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { ProjectsService } from '../projects/projects.service';
import { TeamHiringService } from '../team-hiring/team-hiring.service';
import { currentTeamLeadRoleWhere } from '../team-viewers/team-lead-where';
import { TeamsService } from '../teams/teams.service';
import { adminTeamUids, leadingTeamUids } from './team-rights';
import { TeamRolesService } from './team-roles.service';

/**
 * LAB-3814: what stays closed to a Team Admin. Each rule runs on one team with a lead, a Team Admin and an ordinary
 * member; the lead shows that the door opens at all. LAB-3818: a lead whose role has ended is not a lead, one whose
 * role ends later still is.
 */
const MARKS: Record<string, object> = {
  lead: { teamLead: true, teamAdmin: false },
  admin: { teamLead: false, teamAdmin: true },
  member: { teamLead: false, teamAdmin: false },
  leaving: { teamLead: true, teamAdmin: false, endDate: new Date('2099-01-01') },
  former: { teamLead: true, teamAdmin: false, endDate: new Date('2020-01-01') },
};
const WHO = Object.keys(MARKS);

const make = (type: any, fields: object): any => Object.assign(Object.create(type.prototype), fields);

function setup() {
  const memory = new InMemoryPrisma({
    team: [{ uid: 'team-1', name: 'Acme', status: 'ACTIVE', communityAffiliations: [{ title: 'PL Portfolio' }] }],
    member: WHO.map((uid) => ({
      uid,
      name: uid,
      email: `${uid}@example.com`,
      deletedAt: null,
      hasInactiveEmail: false,
      accessLevel: 'L4',
      memberApproval: { state: 'APPROVED' },
    })),
    teamMemberRole: WHO.map((memberUid) => ({
      id: memberUid,
      memberUid,
      teamUid: 'team-1',
      role: 'Engineer',
      endDate: null,
      ...MARKS[memberUid],
    })),
  });
  const prisma: any = memory.client();
  prisma.jobApplication = {
    findFirst: async ({ where }) => (where.jobOpening.teamUid.in[0] ? { uid: 'app-1' } : null),
  };
  const user = (uid: string) => {
    const rows = memory.all('teamMemberRole').filter((row) => row.memberUid === uid) as any[];
    return {
      uid,
      memberRoles: [],
      isDirectoryAdmin: false,
      leadingTeams: leadingTeamUids(rows),
      adminTeams: adminTeamUids(rows),
      teamMemberRoles: rows,
    };
  };
  const members = make(MembersService, {
    prisma,
    findMemberByEmail: async (email: string) => user(email.split('@')[0]),
    checkIfAdminUser: () => false,
  });
  return {
    prisma,
    members,
    user,
    teams: make(TeamsService, { prisma, teamRoles: make(TeamRolesService, { prisma }) }),
  };
}

const opened = (promise: Promise<unknown>) =>
  promise.then(
    () => true,
    (error) => (error.getStatus?.() === 403 ? false : Promise.reject(error))
  );

type Setup = ReturnType<typeof setup>;

const leads = (info: { leadingTeams: string[] }) => info.leadingTeams.includes('team-1');

const DOORS: [string, (s: Setup, who: string) => Promise<boolean>][] = [
  ['leadingTeams of the member info', async ({ members, user }, who) => leads(members.memberToUserInfo(user(who)))],
  [
    'leadingTeams at sign-in',
    async ({ user }, who) => leads(make(AuthService, {}).memberToUserInfo({ ...user(who), externalId: 'x' })),
  ],
  [
    'leadingTeams of the signed-in member',
    async ({ user }, who) => {
      const stored = { ...user(who), roleAssignments: [], policyAssignmentsV2: [], memberPermissionsV2: [] };
      const prisma = { member: { findUnique: async () => stored } };
      return leads(await make(MembersService, { prisma }).findMemberByEmail(`${who}@example.com`));
    },
  ],
  [
    'the applicants of the team',
    ({ prisma, members, teams }, who) =>
      opened(
        make(TeamHiringService, { prisma, teamsService: teams, membersService: members }).assertCanRead(
          'team-1',
          `${who}@example.com`
        )
      ),
  ],
  [
    'the suggested candidates of a role',
    ({ prisma, members }, who) =>
      opened(
        make(JobMatchService, { prisma, membersService: members }).assertCanAct(
          { teamUid: 'team-1' },
          `${who}@example.com`
        )
      ),
  ],
  [
    "an applicant's CV",
    ({ prisma, members }, who) =>
      opened(
        make(MemberCvImportsService, {
          prisma,
          membersService: members,
          candidatePoolService: { canViewAspirantCv: async () => false },
        }).assertCanView('applicant', `${who}@example.com`)
      ),
  ],
  [
    'the Candidates page',
    async ({ prisma }, who) =>
      (await prisma.teamMemberRole.count({ where: candidatesPageRoleWhere(who, new Date()) })) > 0,
  ],
  [
    'the activation emails to team leads',
    async ({ prisma }, who) =>
      (await prisma.teamMemberRole.count({ where: { memberUid: who, ...currentTeamLeadRoleWhere(new Date()) } })) > 0,
  ],
  [
    'the application emails',
    async ({ prisma }, who) =>
      (await make(JobOpeningsApplicationService, { prisma }).resolveTeamLeads('team-1')).some(
        (lead: any) => lead.uid === who
      ),
  ],
  [
    'the suggested candidates email',
    async ({ prisma }, who) =>
      (await make(SuggestedCandidatesEmailService, { prisma }).loadTeam('team-1')).leads.some(
        (lead: any) => lead.uid === who
      ),
  ],
  [
    'the notices about article comments',
    async ({ prisma }, who) =>
      (await make(ArticleCommentsService, { prisma }).resolveTeamLeads('team-1', 'nobody')).some(
        (lead: any) => lead.uid === who
      ),
  ],
  [
    'the suggested candidates switch in the MCP email preferences',
    async ({ prisma }, who) => {
      const suggested = { get: async () => ({ suggestedCandidatesEmailEnabled: true }) };
      const tools = emailPreferenceTools(
        {} as any,
        { getNotificationSetting: async () => null } as any,
        suggested as any,
        {} as any,
        prisma
      );
      const read = tools.find((tool) => tool.name === 'get_my_email_preferences')!;
      const result: any = await read.execute({ memberUid: who, permissions: new Set() } as any, {});
      return 'suggestedCandidatesEmail' in result.preferences;
    },
  ],
  [
    'deleting a project of the team',
    ({ members, user }, who) =>
      opened(
        make(ProjectsService, { memberService: members }).isMemberAllowedToDelete(user(who), {
          uid: 'p-1',
          maintainingTeamUid: 'team-1',
          createdBy: 'someone',
        })
      ),
  ],
];

describe('what stays closed to a Team Admin (LAB-3814)', () => {
  it.each(DOORS)('%s: a current lead only', async (_label, door) => {
    const s = setup();
    const result = Object.fromEntries(await Promise.all(WHO.map(async (who) => [who, await door(s, who)])));
    expect(result).toEqual({ lead: true, admin: false, member: false, leaving: true, former: false });
  });
});
