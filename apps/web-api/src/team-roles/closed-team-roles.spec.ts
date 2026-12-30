// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM, and cheerio loads undici: neither runs in this jest config.
jest.mock('ai', () => ({}));
jest.mock('@ai-sdk/openai', () => ({}));
jest.mock('@ai-sdk/google', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({}));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

import { MembersService } from '../members/members.service';
import { DATABASES, seed } from './fixtures/team-roles-harness';

/** A profile save keeps roles in INACTIVE teams (LAB-3813), and so the marks on them (LAB-3814). */
describe.each(DATABASES)('roles in closed teams, $name', ({ open }) => {
  let db: ReturnType<typeof open>;
  let service: any;

  beforeAll(() => {
    db = open();
    service = Object.create(MembersService.prototype);
    Object.assign(service, {
      prisma: db.prisma,
      logger: { info: () => undefined, error: () => undefined },
      updateProjectContributions: async () => undefined,
      syncFounderParticipantsTeamForMember: async () => undefined,
    });
  });
  afterAll(() => db.close());

  beforeEach(async () => {
    await seed(db.prisma);
    for (const [uid, marks] of [
      ['closed-led', { teamLead: true, teamAdmin: false }],
      ['closed-edited', { teamLead: false, teamAdmin: true }],
      ['open-led', { teamLead: true, teamAdmin: false }],
      ['open-edited', { teamLead: false, teamAdmin: true }],
    ] as const) {
      await db.prisma.team.create({
        data: { uid, name: uid, accessLevel: 'L1', status: uid.startsWith('closed') ? 'INACTIVE' : 'ACTIVE' },
      });
      await db.prisma.teamMemberRole.create({
        data: { memberUid: 'member', teamUid: uid, role: 'Engineer', mainTeam: false, endDate: null, ...marks },
      });
    }
  });

  const rows = async () => {
    const stored = await db.prisma.teamMemberRole.findMany({ where: { memberUid: 'member' } });
    return Object.fromEntries(
      stored.map((row) => [row.teamUid, `${row.role} ${row.teamLead ? 'lead' : row.teamAdmin ? 'admin' : 'member'}`])
    );
  };
  const save = async (teamAndRoles: Record<string, unknown>[]) => {
    const teamMemberRoles = await db.prisma.teamMemberRole.findMany({ where: { memberUid: 'member' } });
    const form = { name: 'Ada', email: 'member@example.com', teamAndRoles };
    await service.prepareMemberFromParticipantRequest(
      'member',
      form,
      { uid: 'member', teamMemberRoles },
      db.prisma,
      'Update'
    );
  };
  const listed = (teamUid: string, role = 'Engineer') => ({ teamUid, role, mainTeam: false });
  const ALL = {
    'team-1': 'Engineer member',
    'closed-led': 'Engineer lead',
    'closed-edited': 'Engineer admin',
    'open-led': 'Engineer lead',
    'open-edited': 'Engineer admin',
  };

  it('a save that does not list them keeps the rows and both marks', async () => {
    await save([listed('team-1', 'Designer'), listed('open-led'), listed('open-edited')]);
    expect(await rows()).toEqual({ ...ALL, 'team-1': 'Designer member' });
  });

  it('a save that lists them changes the title only', async () => {
    await save(Object.keys(ALL).map((teamUid) => listed(teamUid, 'Designer')));
    expect(await rows()).toEqual(
      Object.fromEntries(Object.entries(ALL).map(([teamUid, role]) => [teamUid, role.replace('Engineer', 'Designer')]))
    );
  });

  it('nobody gives themselves a mark, in an open or a closed team', async () => {
    await db.prisma.teamMemberRole.updateMany({
      where: { memberUid: 'member' },
      data: { teamLead: false, teamAdmin: false },
    });
    await save(Object.keys(ALL).map((uid) => ({ ...listed(uid, 'Designer'), teamLead: true, teamAdmin: true })));
    expect(Object.values(await rows())).toEqual(Array(5).fill('Designer member'));
  });

  it('a team that is open and not listed is left, with its mark', async () => {
    await save([listed('team-1')]);
    expect(await rows()).toEqual({
      'team-1': 'Engineer member',
      'closed-led': 'Engineer lead',
      'closed-edited': 'Engineer admin',
    });
  });

  it('the user info has a closed team in leadingTeams and in adminTeams', async () => {
    const teamMemberRoles = await db.prisma.teamMemberRole.findMany({ where: { memberUid: 'member' } });
    const info = service.memberToUserInfo({ uid: 'member', teamMemberRoles });
    expect(info.leadingTeams.sort()).toEqual(['closed-led', 'open-led']);
    expect(info.adminTeams.sort()).toEqual(['closed-edited', 'open-edited']);
  });

  it('inactiveTeamMemberRoles has the title and the team, no mark and no date', async () => {
    const closed = await service.listClosedTeamRoles('member');
    expect(closed.map(({ teamUid }) => teamUid)).toEqual(['closed-edited', 'closed-led']);
    for (const row of closed) expect(Object.keys(row).sort()).toEqual(['role', 'team', 'teamUid']);
  });
});
