import { Prisma } from '@prisma/client';
import { ADMIN_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { MemberRole } from '../utils/constants';

/**
 * Directory admins as a Prisma filter: the members for whom `isDirectoryAdmin` (`utils/constants.ts`) is true on the
 * member `MembersService.findMemberByEmail` loads. That is the old `DIRECTORYADMIN` member role, or the
 * `directory.admin.full` permission held directly (`memberPermissionsV2`), through a policy (`policyAssignmentsV2`) or
 * through an ACTIVE, not revoked role assignment (`roleAssignments`). Change it together with `isDirectoryAdmin`.
 * F1 (LAB-3534) uses it to leave admins out of a team's viewers.
 */
export function directoryAdminMemberWhere(): Prisma.MemberWhereInput {
  const code = ADMIN_PERMISSIONS.DIRECTORY_FULL;
  return {
    OR: [
      { memberRoles: { some: { name: MemberRole.DIRECTORY_ADMIN } } },
      { memberPermissionsV2: { some: { permission: { code } } } },
      { policyAssignmentsV2: { some: { policy: { policyPermissions: { some: { permission: { code } } } } } } },
      {
        roleAssignments: {
          some: {
            status: 'ACTIVE',
            revokedAt: null,
            role: { rolePermissions: { some: { permission: { code } } } },
          },
        },
      },
    ],
  };
}
