import { MemberController } from '../members/members.controller';
import { MembersService } from '../members/members.service';
import { POSTGRES, seed, testDatabaseUrl } from '../team-roles/fixtures/team-roles-harness';
import { TeamsController } from '../teams/teams.controller';
import { TeamsService } from '../teams/teams.service';

jest.mock('cheerio', () => ({}));
jest.mock('undici', () => ({}));
// The AI SDK behind the enrichment service is not for Jest; nothing here calls a model.
jest.mock('ai', () => ({}));
jest.mock('@ai-sdk/openai', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({}));
jest.mock('@ai-sdk/google', () => ({}));

const make = <T>(type: { prototype: T }, fields: object): T =>
  Object.assign(Object.create(type.prototype as any), fields);
const logger = { info: () => undefined, error: () => undefined };

/** The reads that return whole role rows, with their own query building, on a database whose rows have the date. */
(testDatabaseUrl() ? describe : describe.skip).each(POSTGRES)(
  'no joinedAt in a response, $name (LAB-3815)',
  ({ open }) => {
    let db: ReturnType<typeof open>;
    let membersService: any;
    let members: any;
    let teams: any;

    beforeAll(async () => {
      db = open();
      await seed(db.prisma);
      await db.prisma.member.updateMany({ data: { accessLevel: 'L4' } });
      await db.prisma.team.updateMany({ data: { accessLevel: 'L1' } });
      await db.prisma.team.create({ data: { uid: 'closed', name: 'Closed', accessLevel: 'L1', status: 'INACTIVE' } });
      await db.prisma.teamMemberRole.create({ data: { memberUid: 'member', teamUid: 'closed' } });
      membersService = make(MembersService, { prisma: db.prisma, logger });
      members = make(MemberController, {
        membersService,
        logger,
        jobAspirantFlags: { flagForViewer: async (rows: unknown) => rows },
        withViewerGatedFields: async (member: unknown) => member,
      });
      teams = make(TeamsController, {
        teamsService: make(TeamsService, { prisma: db.prisma, logger }),
        membersService,
        stampIsFollowed: async () => undefined,
      });
    });
    afterAll(() => db.close());

    const query = (values: Record<string, string>) => ({ query: values, headers: {} });
    it.each<[string, () => Promise<unknown>]>([
      ['GET /v1/members/:uid', () => members.findOne(query({}), { params: { uid: 'member' } })],
      [
        'GET /v1/members/:uid, signed in, with inactiveTeamMemberRoles',
        async () => {
          const viewer = { ...query({}), userEmail: 'lead@example.com' };
          const member = await members.findOne(viewer, { params: { uid: 'member' } });
          expect(member.inactiveTeamMemberRoles).toHaveLength(1);
          return member;
        },
      ],
      ['GET /v1/members?with=teamMemberRoles', () => members.findAll(query({ with: 'teamMemberRoles' }))],
      ['GET /v1/members?with=teamMemberRoles.team', () => members.findAll(query({ with: 'teamMemberRoles.team' }))],
      ['GET /v1/teams?with=teamMemberRoles', () => teams.findAll(query({ with: 'teamMemberRoles' }))],
      ['GET /v1/teams?with=teamMemberRoles.member', () => teams.findAll(query({ with: 'teamMemberRoles.member' }))],
      ['the user info', () => membersService.findMemberByEmail('member@example.com')],
    ])('%s', async (_, read) => {
      const body = JSON.stringify(await read());
      expect(body).toContain('"teamLead":');
      expect(body).not.toContain('joinedAt');
    });
  }
);
