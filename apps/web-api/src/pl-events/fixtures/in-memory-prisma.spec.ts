import { directoryVisibleMemberWhere } from '../../members/member-visibility';
import { InMemoryPrisma } from './in-memory-prisma';

/** LAB-3637: the relations the real member and team `where` read, from their tables. */
describe('InMemoryPrisma: member visibility relations', () => {
  const db = new InMemoryPrisma({
    image: [
      { uid: 'img-1', url: 'https://img/1.png' },
      { uid: 'img-team', url: 'https://img/team.png' },
    ],
    member: [
      { uid: 'approved', name: 'Approved', imageUid: 'img-1' },
      { uid: 'rejected', name: 'Rejected' },
      { uid: 'visible-by-policy', name: 'Policy' },
      { uid: 'visible-by-grant', name: 'Grant' },
      { uid: 'pending', name: 'Pending' },
      { uid: 'rejected-with-grant', name: 'Rejected with grant' },
      { uid: 'service-account', name: 'Service account', isServiceAccount: true },
    ],
    memberApproval: [
      { uid: 'a1', memberUid: 'approved', state: 'APPROVED' },
      { uid: 'a2', memberUid: 'rejected', state: 'REJECTED' },
      { uid: 'a3', memberUid: 'pending', state: 'PENDING' },
      { uid: 'a4', memberUid: 'rejected-with-grant', state: 'REJECTED' },
      { uid: 'a5', memberUid: 'service-account', state: 'APPROVED' },
    ],
    permission: [{ uid: 'perm-visible', code: 'member.profile.visible' }],
    policy: [{ uid: 'pol-1', code: 'pilot' }],
    policyPermission: [{ uid: 'pp-1', policyUid: 'pol-1', permissionUid: 'perm-visible' }],
    policyAssignment: [{ uid: 'pa-1', memberUid: 'visible-by-policy', policyUid: 'pol-1' }],
    memberPermissionV2: [
      { uid: 'mp-1', memberUid: 'visible-by-grant', permissionUid: 'perm-visible' },
      { uid: 'mp-2', memberUid: 'rejected-with-grant', permissionUid: 'perm-visible' },
    ],
    team: [{ uid: 't1', name: 'Team', logoUid: 'img-team' }],
  });

  it('directoryVisibleMemberWhere() finds approved members and members holding member.profile.visible', () => {
    const found = db.findMany('member', { where: directoryVisibleMemberWhere() }).map((row) => row.uid);
    expect(found.sort()).toEqual(['approved', 'visible-by-grant', 'visible-by-policy']);
  });

  it('member.image and team.logo come from the image table', () => {
    expect(db.findMany('member', { where: { uid: 'approved' }, select: { image: { select: { url: true } } } })).toEqual(
      [{ image: { url: 'https://img/1.png' } }]
    );
    expect(db.findMany('member', { where: { uid: 'pending' }, select: { image: { select: { url: true } } } })).toEqual([
      { image: null },
    ]);
    expect(db.findMany('team', { select: { logo: { select: { url: true } } } })).toEqual([
      { logo: { url: 'https://img/team.png' } },
    ]);
  });

  it('counts findMany calls per model', async () => {
    const counted = new InMemoryPrisma({ member: [], team: [] });
    const client = counted.client();
    await client.member.findMany({});
    await client.member.findMany({});
    await client.team.findFirst({});
    expect(counted.findManyCalls('member')).toBe(2);
    expect(counted.findManyCalls('team')).toBe(0);
  });
});

describe('InMemoryPrisma: equals with mode insensitive is ILIKE', () => {
  const client = new InMemoryPrisma({
    team: [
      { uid: 't1', name: 'Protocol_Labs' },
      { uid: 't2', name: 'ProtocolXLabs' },
      { uid: 't3', name: 'Acme\\' },
    ],
  }).client();
  const uids = async (equals: string) =>
    (await client.team.findMany({ where: { name: { equals, mode: 'insensitive' } } })).map((row: any) => row.uid);

  it('treats % and _ as wildcards and a backslash as the escape, ignoring case', async () => {
    expect(await uids('%')).toEqual(['t1', 't2', 't3']);
    expect(await uids('protocol_labs')).toEqual(['t1', 't2']);
    expect(await uids('protocol\\_labs')).toEqual(['t1']);
    expect(await uids('ACME\\\\')).toEqual(['t3']);
  });

  it('runs startsWith and contains with mode insensitive as ILIKE too, as Prisma 4.4 binds them', async () => {
    const where = (op: 'startsWith' | 'contains', text: string) => ({
      name: { [op]: text, mode: 'insensitive' as const },
    });
    const found = async (op: 'startsWith' | 'contains', text: string) =>
      (await client.team.findMany({ where: where(op, text) })).map((row: any) => row.uid);
    expect(await found('startsWith', 'protocol_')).toEqual(['t1', 't2']);
    expect(await found('startsWith', 'protocol\\_')).toEqual(['t1']);
    expect(await found('contains', '_')).toEqual(['t1', 't2', 't3']);
    expect(await found('contains', '\\_')).toEqual(['t1']);
    expect(await found('startsWith', 'ACME')).toEqual(['t3']);
  });

  it('throws on a pattern that ends in a backslash, as Postgres does', async () => {
    await expect(uids('Acme\\')).rejects.toThrow('LIKE pattern must not end with escape character');
  });

  it('keeps plain equality without mode insensitive', async () => {
    expect(
      (await client.team.findMany({ where: { name: { equals: 'Protocol_Labs' } } })).map((r: any) => r.uid)
    ).toEqual(['t1']);
  });
});

/** LAB-3638: the "not going" table and the association default. */
describe('InMemoryPrisma: pLEventGuestOptOut and fromHostName', () => {
  it('createMany with skipDuplicates stores a duplicate (event, member) pair once', async () => {
    const db = new InMemoryPrisma({ pLEventGuestOptOut: [{ uid: 'o1', eventUid: 'e1', memberUid: 'm1' }] });
    const client = db.client();
    const result = await client.pLEventGuestOptOut.createMany({
      data: [
        { eventUid: 'e1', memberUid: 'm1' },
        { eventUid: 'e1', memberUid: 'm2' },
        { eventUid: 'e2', memberUid: 'm1' },
      ],
      skipDuplicates: true,
    });
    expect(result).toEqual({ count: 2 });
    expect(db.all('pLEventGuestOptOut').map((row) => `${row.eventUid}:${row.memberUid}`)).toEqual([
      'e1:m1',
      'e1:m2',
      'e2:m1',
    ]);
    await client.pLEventGuestOptOut.deleteMany({ where: { memberUid: 'm1', eventUid: { in: ['e1'] } } });
    expect(db.all('pLEventGuestOptOut')).toHaveLength(2);
  });

  it('a pLEventAssociation row reads fromHostName false unless it says otherwise', async () => {
    const db = new InMemoryPrisma({ pLEventAssociation: [{ uid: 'a1' }, { uid: 'a2', fromHostName: true }] });
    await db.client().pLEventAssociation.create({ data: { uid: 'a3' } });
    expect(db.findMany('pLEventAssociation', { where: { fromHostName: false } }).map((row) => row.uid)).toEqual([
      'a1',
      'a3',
    ]);
  });
});

describe('InMemoryPrisma: $transaction (LAB-3681)', () => {
  it('a callback that throws rolls back its creates, updates and deletes; the rows keep their identity', async () => {
    const db = new InMemoryPrisma({
      pLEventAssociation: [{ uid: 'a1', eventUid: 'e1' }],
      pLEventGuest: [{ uid: 'g1', eventUid: 'e1', associationUid: 'a1', isHost: false }],
    });
    const client = db.client();
    const guest = db.all('pLEventGuest')[0];

    await expect(
      client.$transaction(async (tx: ReturnType<InMemoryPrisma['client']>) => {
        await tx.pLEventGuest.update({ where: { uid: 'g1' }, data: { isHost: true } });
        await tx.pLEventAssociation.create({ data: { uid: 'a2', eventUid: 'e1' } });
        await tx.pLEventAssociation.deleteMany({ where: { uid: 'a1' } });
        throw new Error('rollback');
      })
    ).rejects.toThrow('rollback');

    expect(db.all('pLEventAssociation').map((row) => row.uid)).toEqual(['a1']);
    expect(db.all('pLEventGuest')).toEqual([guest]);
    expect(db.all('pLEventGuest')[0]).toBe(guest);
    expect(guest.isHost).toBe(false);
  });

  it('a callback that returns keeps its writes', async () => {
    const db = new InMemoryPrisma({ pLEventAssociation: [] });
    await db
      .client()
      .$transaction(async (tx: ReturnType<InMemoryPrisma['client']>) =>
        tx.pLEventAssociation.create({ data: { uid: 'a1' } })
      );
    expect(db.all('pLEventAssociation').map((row) => row.uid)).toEqual(['a1']);
  });
});
