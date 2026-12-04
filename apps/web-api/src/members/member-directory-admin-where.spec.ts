import { directoryAdminMemberWhere } from './member-directory-admin-where';

describe('directoryAdminMemberWhere (LAB-3534)', () => {
  it('matches the four ways isDirectoryAdmin sees an admin on the member findMemberByEmail loads', () => {
    expect(directoryAdminMemberWhere()).toEqual({
      OR: [
        { memberRoles: { some: { name: 'DIRECTORYADMIN' } } },
        { memberPermissionsV2: { some: { permission: { code: 'directory.admin.full' } } } },
        {
          policyAssignmentsV2: {
            some: { policy: { policyPermissions: { some: { permission: { code: 'directory.admin.full' } } } } },
          },
        },
        {
          roleAssignments: {
            some: {
              status: 'ACTIVE',
              revokedAt: null,
              role: { rolePermissions: { some: { permission: { code: 'directory.admin.full' } } } },
            },
          },
        },
      ],
    });
  });
});
