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
    ],
    memberApproval: [
      { uid: 'a1', memberUid: 'approved', state: 'APPROVED' },
      { uid: 'a2', memberUid: 'rejected', state: 'REJECTED' },
      { uid: 'a3', memberUid: 'pending', state: 'PENDING' },
      { uid: 'a4', memberUid: 'rejected-with-grant', state: 'REJECTED' },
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
