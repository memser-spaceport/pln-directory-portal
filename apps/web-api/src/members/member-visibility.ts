import { Prisma } from '@prisma/client';
import { MEMBER_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';

const hasProfileVisiblePermission: Prisma.MemberWhereInput = {
  OR: [
    {
      policyAssignmentsV2: {
        some: {
          policy: {
            policyPermissions: {
              some: { permission: { code: MEMBER_PERMISSIONS.PROFILE_VISIBLE } },
            },
          },
        },
      },
    },
    {
      memberPermissionsV2: {
        some: { permission: { code: MEMBER_PERMISSIONS.PROFILE_VISIBLE } },
      },
    },
  ],
};

/** Members that appear on directory list/search. Approved people only. */
export function directoryListedMemberWhere(): Prisma.MemberWhereInput {
  return { isServiceAccount: false, memberApproval: { state: { in: ['APPROVED'] } } };
}

/**
 * Members whose public profile is reachable. Approved, or holding
 * `member.profile.visible` and not REJECTED.
 *
 * This rule is also hand-written in SQL as `DIRECTORY_VISIBLE_MEMBER_SQL` in
 * `lambda/lambda-opensearch-sync/index.mjs`, which decides who reaches the
 * OpenSearch `member` index behind global search. The two must agree — change
 * one, change the other. (Unifying them behind a Postgres view is the eventual
 * fix; until then this comment is the only thing linking them.)
 */
export function directoryVisibleMemberWhere(): Prisma.MemberWhereInput {
  return {
    isServiceAccount: false,
    OR: [
      directoryListedMemberWhere(),
      {
        AND: [{ NOT: { memberApproval: { state: 'REJECTED' } } }, hasProfileVisiblePermission],
      },
    ],
  };
}

/**
 * Members who show their email. A caller with `member.contacts.read` may find a visible member by email only when this
 * holds: the rule of the global search email lookup, also used when an event host is matched by email (LAB-3755).
 */
export const SHOWS_EMAIL_MEMBER_WHERE = { preferences: { path: ['showEmail'], equals: true } };

const ADMIN_ONLY_MEMBER_FIELDS = [
  'deletedAt',
  'deletionReason',
  'memberState',
  'roles',
  'policies',
  'permissions',
  'effectivePermissions',
] as const;

function getNormalizedMemberState(member: Record<string, unknown>): string {
  return typeof member.memberState === 'string' ? member.memberState.trim().toUpperCase() : '';
}

function isMemberDirectoryVisible(member: Record<string, unknown>, state: string): boolean {
  if (!state) return true;
  if (state === 'APPROVED') return true;
  if (state === 'REJECTED') return false;
  const effectivePermissions = member.effectivePermissions;
  if (!Array.isArray(effectivePermissions)) return false;
  return effectivePermissions.some((permission) => {
    const code = typeof permission === 'string' ? permission : (permission as { code?: string })?.code;
    return code === MEMBER_PERMISSIONS.PROFILE_VISIBLE;
  });
}

/**
 * Presents a full member row to a viewer. Self/admin viewers (`canSee`) get the row unchanged.
 * Everyone else gets `null` for a soft-deleted or non-directory-visible member (callers answer 404)
 * and otherwise the row without deletion and access-control fields. Pure; never mutates `member`.
 */
export function presentAdminOnlyMemberFieldsForViewer<T extends Record<string, unknown>>(
  member: T,
  canSee: boolean
): T | null {
  if (canSee) return member;
  if (member.deletedAt) return null;
  const state = getNormalizedMemberState(member);
  if (!isMemberDirectoryVisible(member, state)) return null;
  const copy: Record<string, unknown> = { ...member };
  for (const field of ADMIN_ONLY_MEMBER_FIELDS) delete copy[field];
  if (state) {
    copy.isDirectoryVisible = true;
  }
  return copy as T;
}
