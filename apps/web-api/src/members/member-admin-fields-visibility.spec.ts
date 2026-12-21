import { MEMBER_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { presentAdminOnlyMemberFieldsForViewer } from './member-visibility';

describe('presentAdminOnlyMemberFieldsForViewer', () => {
  const base = {
    uid: 'm1',
    name: 'Jane Smith',
    deletedAt: null as Date | null,
    deletionReason: 'spam',
    memberState: 'Approved',
    roles: [{ code: 'ADMIN' }],
    policies: [{ code: 'P' }],
    permissions: [{ code: 'X' }],
    effectivePermissions: [{ code: 'X' }],
  };

  it('returns null for a soft-deleted member when viewer cannot see', () => {
    expect(presentAdminOnlyMemberFieldsForViewer({ ...base, deletedAt: new Date() }, false)).toBeNull();
  });

  it('strips deletion and access-control fields for visible members and marks directory visibility', () => {
    expect(presentAdminOnlyMemberFieldsForViewer(base, false)).toEqual({
      uid: 'm1',
      name: 'Jane Smith',
      isDirectoryVisible: true,
    });
  });

  it('returns null for pending members without profile visibility permission', () => {
    expect(
      presentAdminOnlyMemberFieldsForViewer({ ...base, memberState: 'PENDING', effectivePermissions: [] }, false)
    ).toBeNull();
  });

  it('allows non-rejected members who hold member.profile.visible', () => {
    expect(
      presentAdminOnlyMemberFieldsForViewer(
        {
          ...base,
          memberState: 'PENDING',
          effectivePermissions: [{ code: MEMBER_PERMISSIONS.PROFILE_VISIBLE }],
        },
        false
      )
    ).toEqual({
      uid: 'm1',
      name: 'Jane Smith',
      isDirectoryVisible: true,
    });
  });

  it('returns null for rejected members even if they hold member.profile.visible', () => {
    expect(
      presentAdminOnlyMemberFieldsForViewer(
        {
          ...base,
          memberState: 'REJECTED',
          effectivePermissions: [{ code: MEMBER_PERMISSIONS.PROFILE_VISIBLE }],
        },
        false
      )
    ).toBeNull();
  });

  it('preserves rows that do not carry memberState (e.g. external-id lookup)', () => {
    expect(
      presentAdminOnlyMemberFieldsForViewer(
        { uid: 'm1', name: 'Jane Smith', deletedAt: null, deletionReason: null },
        false
      )
    ).toEqual({ uid: 'm1', name: 'Jane Smith' });
  });

  it('keeps everything for self/admin, including soft-deleted or pending rows', () => {
    const deleted = { ...base, deletedAt: new Date(), memberState: 'PENDING' };
    expect(presentAdminOnlyMemberFieldsForViewer(deleted, true)).toBe(deleted);
  });
});
