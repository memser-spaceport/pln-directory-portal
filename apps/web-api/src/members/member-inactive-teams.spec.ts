// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse.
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

import { MemberController } from './members.controller';
import { MembersService } from './members.service';

describe('GET /v1/members/:uid inactiveTeamMemberRoles', () => {
  const closed = [{ teamUid: 't2', role: 'CTO', team: { uid: 't2', name: 'Closed', logo: null } }];
  const active = [{ teamUid: 't1', role: 'Dev' }];

  function build() {
    const membersService = {
      findOne: jest.fn().mockResolvedValue({ uid: 'm1', name: 'Ada', teamMemberRoles: active }),
      findMemberByEmail: jest.fn().mockResolvedValue({ uid: 'viewer', isDirectoryAdmin: false }),
      listClosedTeamRoles: jest.fn().mockResolvedValue(closed),
    };
    const controller: MemberController = Object.create(MemberController.prototype);
    Object.assign(controller, { membersService, logger: { error: jest.fn() } });
    const get = (userEmail?: string): Promise<any> =>
      controller.findOne({ query: {}, userEmail } as any, { params: { uid: 'm1' } } as any);
    return { get, membersService };
  }

  it('gives a signed-in viewer the closed teams apart from teamMemberRoles', async () => {
    const { get } = build();
    expect(await get('viewer@example.com')).toMatchObject({
      teamMemberRoles: active,
      inactiveTeamMemberRoles: closed,
    });
  });

  it('gives a signed-out request no closed teams', async () => {
    const { get, membersService } = build();
    expect(await get()).not.toHaveProperty('inactiveTeamMemberRoles');
    expect(membersService.listClosedTeamRoles).not.toHaveBeenCalled();
  });

  it('reads INACTIVE teams that are not L0, null access level included, by name', async () => {
    const findMany = jest.fn().mockResolvedValue(closed);
    const service: MembersService = Object.create(MembersService.prototype);
    Object.assign(service, { prisma: { teamMemberRole: { findMany } } });

    expect(await service.listClosedTeamRoles('m1')).toEqual(closed);
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: {
        memberUid: 'm1',
        team: { AND: [{ status: 'INACTIVE' }, { OR: [{ accessLevel: null }, { accessLevel: { not: 'L0' } }] }] },
      },
      orderBy: { team: { name: 'asc' } },
    });
  });
});

describe('a profile save and roles in INACTIVE teams', () => {
  const role = (teamUid: string, mainTeam = false) => ({ teamUid, role: 'Dev', mainTeam, roleTags: [] });

  async function save(teamAndRoles: ReturnType<typeof role>[]) {
    const service: MembersService = Object.create(MembersService.prototype);
    Object.assign(service, {
      updateProjectContributions: jest.fn(),
      syncFounderParticipantsTeamForMember: jest.fn(),
    });
    const teamMemberRole = {
      findMany: jest.fn().mockResolvedValue([{ teamUid: 'inactive' }]),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
    };
    const existing = { uid: 'm1', teamMemberRoles: [role('a', true), role('b'), role('inactive')] };
    await service.prepareMemberFromParticipantRequest(
      'm1',
      { name: 'Ada', email: 'ada@example.com', teamAndRoles },
      existing as any,
      { teamMemberRole } as any,
      'Update'
    );
    return teamMemberRole;
  }

  it('deletes nothing when the request lists every active team', async () => {
    const { deleteMany, createMany } = await save([role('a', true), role('b')]);
    expect(deleteMany).not.toHaveBeenCalled();
    expect(createMany).not.toHaveBeenCalled();
  });

  it('still deletes an active team that the request does not list', async () => {
    const { deleteMany } = await save([role('a', true)]);
    expect(deleteMany.mock.calls).toEqual([[{ where: { teamUid: { in: ['b'] }, memberUid: 'm1' } }]]);
  });
});
