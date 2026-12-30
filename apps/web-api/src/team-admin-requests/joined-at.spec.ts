import { Prisma } from '@prisma/client';
import { POSTGRES, seed, testDatabaseUrl } from '../team-roles/fixtures/team-roles-harness';
import { forgetJoinedAtOfThisTransaction, joinedAtOfMember, joinedAtOnTeam, keepJoinedAt } from './joined-at';

describe('TeamMemberRole.joinedAt (LAB-3815)', () => {
  // Reads that take the whole role row (`include: { teamMemberRoles: true }`) return every field the client knows.
  it('is not a field of the Prisma client, so no read can return it and no write can set it', () => {
    const model = Prisma.dmmf.datamodel.models.find(({ name }) => name === 'TeamMemberRole');
    const fields = model?.fields.map(({ name }) => name);
    expect(fields).toContain('teamAdmin');
    expect(fields).not.toContain('joinedAt');
  });
});

(testDatabaseUrl() ? describe : describe.skip).each(POSTGRES)('joinedAt, $name (LAB-3815)', ({ open }) => {
  let db: ReturnType<typeof open>;
  const day = new Date('2026-01-02T03:04:05.678Z');
  const team = (memberUid: string) => joinedAtOnTeam(db.prisma, 'team-1', [memberUid]);

  beforeAll(() => {
    db = open();
  });
  beforeEach(() => seed(db.prisma));
  afterAll(() => db.close());

  it('is the time the row was added, in UTC', async () => {
    const joinedAt = (await team('member')).get('member');
    expect(Math.abs(Date.now() - (joinedAt?.getTime() ?? 0))).toBeLessThan(60000);
    expect((await joinedAtOnTeam(db.prisma, 'team-1', [])).size).toBe(0);
  });

  it('is not in a role row read from either side', async () => {
    const member = await db.prisma.member.findFirst({
      where: { uid: 'member' },
      include: { teamMemberRoles: { include: { team: { include: { teamMemberRoles: true } } } } },
    });
    expect(member.teamMemberRoles[0].team.teamMemberRoles.length).toBeGreaterThan(1);
    expect(JSON.stringify(member)).not.toContain('joinedAt');
  });

  it.each([day, null])('%s stays when the rows are written again', async (joinedAt) => {
    await keepJoinedAt(db.prisma, 'member', [{ teamUid: 'team-1', joinedAt }]);
    const before = await joinedAtOfMember(db.prisma, 'member');
    await db.prisma.teamMemberRole.deleteMany({ where: { memberUid: 'member' } });
    await db.prisma.teamMemberRole.create({ data: { memberUid: 'member', teamUid: 'team-1' } });
    await keepJoinedAt(db.prisma, 'member', before);
    expect((await team('member')).get('member')).toEqual(joinedAt);
  });

  it('an import forgets it on the rows it adds, and only there', async () => {
    await db.prisma.$transaction([
      db.prisma.teamMemberRole.create({ data: { memberUid: 'new', teamUid: 'team-1' } }),
      forgetJoinedAtOfThisTransaction(db.prisma),
    ]);
    expect((await team('new')).get('new')).toBeNull();
    expect((await team('member')).get('member')).toBeInstanceOf(Date);
  });
});
