import { InvestorBulkProvisionService } from '../investors/investor-bulk-provision.service';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { TeamMemberRolesService } from '../team-member-roles/team-member-roles.service';

jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

import { MembersService } from '../members/members.service';
import { AuthService } from '../auth/auth.service';
import { DemoDayParticipantsService } from '../demo-days/demo-day-participants.service';

const make = (type: any, fields: object): any => Object.assign(Object.create(type.prototype), fields);

/** A Team Admin of `team-1`. The fake refuses a row with both marks, as the CHECK in the database does. */
function setup() {
  const memory = new InMemoryPrisma({
    team: [{ uid: 'team-1', name: 'Acme', airtableRecId: 'rec-team', contactMethod: 'a@example.com' }],
    member: [{ uid: 'ada', name: 'Ada', email: 'ada@example.com', airtableRecId: 'rec-ada' }],
    teamMemberRole: [
      {
        memberUid: 'ada',
        teamUid: 'team-1',
        role: 'COO',
        mainTeam: true,
        teamLead: false,
        teamAdmin: true,
        endDate: null,
      },
    ],
  });
  const prisma: any = memory.client();
  const own = () => memory.all('teamMemberRole').find((row) => row.memberUid === 'ada') as any;
  return { memory, prisma, own };
}

describe('the marks of a team role (LAB-3814)', () => {
  describe('other writers that raise a Team Admin to lead clear the admin mark', () => {
    it('the Airtable import', async () => {
      const { prisma, own } = setup();
      prisma.$transaction = (writes: Promise<unknown>[]) => Promise.all(writes);
      prisma.$executeRaw = async () => 0;
      const service = new TeamMemberRolesService(prisma);
      await service.insertManyFromAirtable(
        [{ id: 'rec-ada', fields: { Teams: ['rec-team'], 'Team lead': true } }] as any,
        [{ id: 'rec-team', fields: { Name: 'Acme' } }] as any
      );
      expect(own()).toMatchObject({ teamLead: true, teamAdmin: false });
    });

    const addFounder = async (prisma: any, role: object) => {
      const stop = new Error('the rest of the route is not under test');
      const member = {
        uid: 'ada',
        memberApproval: { state: 'APPROVED' },
        teamMemberRoles: [{ ...role, team: { uid: 'team-1' } }],
      };
      const service = make(DemoDayParticipantsService, {
        prisma: {
          ...prisma,
          member: { findUnique: async () => member },
          demoDayParticipant: { findUnique: async () => null, findFirst: async () => null },
        },
        demoDaysService: {
          getDemoDayByUidOrSlug: async () => ({ uid: 'dd', host: 'x' }),
          assertActorCanManageDemoDayOrThrow: async () => undefined,
        },
        membersService: {},
        ensureTeamFundraisingProfile: async () => Promise.reject(stop),
      });
      await expect(service.addParticipant('dd', { memberUid: 'ada', type: 'FOUNDER' }, 'staff')).rejects.toBe(stop);
    };
    const uploadInvestor = async (prisma: any, row: object = {}) => {
      const tx = {
        ...prisma,
        member: { findFirst: jest.fn(), update: jest.fn() },
        investorProfile: { findUnique: async () => ({ uid: 'profile' }), update: jest.fn() },
        team: { findFirst: async () => ({ uid: 'team-1', name: 'Acme', contactMethod: 'a@b.c' }), update: jest.fn() },
      };
      const { summaryDelta } = await new InvestorBulkProvisionService().provisionInvestorFromBulkRow(
        tx as never,
        {
          email: 'ada@example.com',
          name: 'Ada',
          organization: 'Acme',
          investmentType: 'FUND',
          role: 'Lead',
          ...row,
        } as never,
        { uid: 'ada', email: 'ada@example.com', investorProfile: null, teamMemberRoles: [] } as never,
        { teamCache: new Map(), telegramOwnerCache: new Map() }
      );
      return summaryDelta;
    };

    it('a founder added to a demo day', async () => {
      const { prisma, own } = setup();
      await addFounder(prisma, own());
      expect(own()).toMatchObject({ teamLead: true, teamAdmin: false });
    });

    it('an investor upload', async () => {
      const { prisma, own } = setup();
      await uploadInvestor(prisma);
      expect(own()).toMatchObject({ teamLead: true, teamAdmin: false });
    });

    // LAB-3818: a mark on a role that has ended counts for nothing, so who gives it clears the end date.
    describe.each([
      ['a member', { teamLead: false, teamAdmin: false }],
      ['a team admin', { teamLead: false, teamAdmin: true }],
      ['a lead', { teamLead: true, teamAdmin: false }],
    ])('%s whose role on the team has an end date', (_who, marks) => {
      const past = new Date('2026-01-01');
      const later = new Date('2099-01-01');

      it.each([
        ['past', past, null],
        ['later', later, later],
      ])('a founder added to a demo day: %s', async (_when, endDate, expected) => {
        const { prisma, own } = setup();
        Object.assign(own(), marks, { endDate });
        await addFounder(prisma, { ...own() });
        expect(own()).toMatchObject({ teamLead: true, teamAdmin: false, endDate: expected });
      });

      it.each([
        ['past', past, null],
        ['later', later, later],
      ])('an investor upload: %s', async (when, endDate, expected) => {
        const { prisma, own } = setup();
        Object.assign(own(), marks, { endDate });
        const summary = await uploadInvestor(prisma);
        expect(own()).toMatchObject({ teamLead: true, teamAdmin: false, endDate: expected });
        expect(summary.promotedToLead).toBe(marks.teamLead && when === 'later' ? 0 : 1);
      });

      it('an investor upload that gives no mark does not bring them back', async () => {
        const { prisma, own } = setup();
        Object.assign(own(), marks, { endDate: past });
        await uploadInvestor(prisma, { role: 'Contributor', makeTeamLead: false });
        expect(own().endDate).toEqual(past);
      });
    });
  });

  describe('a member profile save', () => {
    const save = (prisma: any, rows: object[]) => {
      const service = make(MembersService, { prisma, syncFounderParticipantsTeamForMember: async () => undefined });
      const existing = {
        teamMemberRoles: [{ teamUid: 'team-1', role: 'COO', mainTeam: true, teamLead: false, teamAdmin: true }],
      };
      return service.updateTeamMemberRoles({ teamAndRoles: rows }, existing, 'ada', prisma);
    };

    it('keeps the admin mark on a new title, whatever marks the body has', async () => {
      const { prisma, own } = setup();
      await save(prisma, [{ teamUid: 'team-1', role: 'CEO', mainTeam: true, teamLead: true, teamAdmin: false }]);
      expect(own()).toMatchObject({ role: 'CEO', teamLead: false, teamAdmin: true });
    });

    it('ends the role when the member leaves, and a new row is an ordinary one', async () => {
      const { memory, prisma } = setup();
      await save(prisma, [{ teamUid: 'team-2', role: 'CEO', mainTeam: true, teamLead: true, teamAdmin: true }]);
      const rows = memory.all('teamMemberRole');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ teamUid: 'team-2', teamLead: false });
      expect(rows[0].teamAdmin ?? false).toBe(false);
    });
  });

  describe('user info', () => {
    const ROWS = [
      { teamUid: 'led', teamLead: true, teamAdmin: false, endDate: null },
      { teamUid: 'administered', teamLead: false, teamAdmin: true, endDate: null },
      { teamUid: 'plain', teamLead: false, teamAdmin: false, endDate: null },
    ];
    const record = { uid: 'ada', name: 'Ada', email: 'ada@example.com', memberRoles: [], teamMemberRoles: ROWS };
    const expected = { leadingTeams: ['led'], adminTeams: ['administered'] };

    it.each<[string, () => unknown]>([
      [
        'findMemberByEmail',
        () =>
          make(MembersService, {
            prisma: { member: { findUnique: async () => record } },
            buildMemberAuthorization: () => ({ effectivePermissionCodes: [] }),
          }).findMemberByEmail('ada@example.com'),
      ],
      ['the email change', () => make(MembersService, {}).memberToUserInfo(record)],
      ['the sign-in', () => make(AuthService, {}).memberToUserInfo(record)],
    ])('%s lists the teams a member administers apart from those they lead', async (_label, read) => {
      expect(await read()).toMatchObject(expected);
    });
  });
});
