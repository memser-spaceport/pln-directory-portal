import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  DATABASES,
  POSTGRES,
  rolesOf,
  rolesService,
  seed,
  STORED_ROLES,
  testDatabaseUrl,
} from './fixtures/team-roles-harness';
import { LEAD_MARKS } from './team-rights';
import { TeamRolesService } from './team-roles.service';

describe.each(DATABASES)('TeamRolesService, $name (LAB-3814)', ({ open }) => {
  let db: ReturnType<typeof open>;
  let prisma: any;
  let roles: TeamRolesService;

  beforeAll(() => {
    db = open();
  });
  beforeEach(async () => {
    prisma = db.prisma;
    await seed(prisma);
    roles = rolesService(prisma).roles;
  });
  afterAll(() => db.close());

  const make = (actorUid: string, memberUid: string) =>
    prisma.$transaction((tx: any) => roles.makeTeamAdmin({ tx, teamUid: 'team-1', memberUid, actorUid }));

  it.each(['lead', 'admin', 'staff'])('%s makes a member a team admin', async (actor) => {
    await expect(make(actor, 'member')).resolves.toBe('made-admin');
    expect(await rolesOf(prisma)).toEqual({ ...STORED_ROLES, member: 'admin' });
  });

  it.each([
    ['admin', 'already-admin'],
    ['lead2', 'already-lead'],
  ])('leaves %s as they are: %s', async (memberUid, result) => {
    await expect(make('lead', memberUid)).resolves.toBe(result);
    expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
  });

  it.each(['member', 'ended', 'ended-lead', 'other-lead', 'new'])('refuses %s', async (actor) => {
    await expect(make(actor, 'member')).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
  });

  it.each(['new', 'ended', 'ended-lead'])('answers 409 for %s, who is not on the team', async (memberUid) => {
    await expect(make('lead', memberUid)).rejects.toBeInstanceOf(ConflictException);
  });

  it("rolls back with the caller's transaction", async () => {
    const failing = prisma.$transaction(async (tx: any) => {
      await roles.makeTeamAdmin({ tx, teamUid: 'team-1', memberUid: 'member', actorUid: 'lead' });
      throw new Error('the request was closed by someone else');
    });
    await expect(failing).rejects.toThrow('closed by someone else');
    expect(await rolesOf(prisma)).toEqual(STORED_ROLES);
  });

  it('tells the role of each person', async () => {
    const people = ['lead', 'admin', 'member', 'ended', 'other-lead', 'staff'];
    expect(await Promise.all(people.map((uid) => roles.standingOf('team-1', uid)))).toEqual([
      'lead',
      'admin',
      'member',
      null,
      null,
      null,
    ]);
  });

  it('lists the current reviewers: leads first, then by name', async () => {
    const role = (memberUid: string, data: object) =>
      prisma.teamMemberRole.update({ where: { memberUid_teamUid: { memberUid, teamUid: 'team-1' } }, data });
    const review = async () => (await roles.currentReviewers('team-1')).map(({ uid, role }) => `${uid}:${role}`);
    // `aaron` has the first name of all and is an admin.
    await prisma.member.update({ where: { uid: 'admin2' }, data: { name: 'aaron' } });
    expect(await review()).toEqual(['lead:lead', 'lead2:lead', 'admin2:admin', 'admin:admin']);
    await role('lead2', { endDate: new Date('2026-01-01') });
    await role('admin2', { endDate: new Date('2099-01-01') });
    await prisma.memberApproval.updateMany({ where: { memberUid: 'admin' }, data: { state: 'REJECTED' } });
    expect(await review()).toEqual(['lead:lead', 'admin2:admin']);
    await prisma.member.update({ where: { uid: 'lead' }, data: { deletedAt: new Date() } });
    expect(await review()).toEqual(['admin2:admin']);
  });
});

(testDatabaseUrl() ? describe : describe.skip).each(POSTGRES)('the database, $name (LAB-3814)', ({ open }) => {
  it('refuses a row with both marks, and takes LEAD_MARKS on a team admin', async () => {
    const { prisma, close } = open();
    try {
      await seed(prisma);
      const where = { memberUid_teamUid: { memberUid: 'admin', teamUid: 'team-1' } };
      await expect(prisma.teamMemberRole.update({ where, data: { teamLead: true } })).rejects.toThrow(
        'TeamMemberRole_one_mark_check'
      );
      await prisma.teamMemberRole.update({ where, data: LEAD_MARKS });
      expect(await rolesOf(prisma)).toEqual({ ...STORED_ROLES, admin: 'lead' });
    } finally {
      await close();
    }
  });
});
