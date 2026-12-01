import { Prisma } from '@prisma/client';
import { ADMIN_PERMISSIONS, MEMBER_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import type { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';

/**
 * Which of a member's contact fields a given viewer may see (LAB-3477).
 *
 * This is the backend copy of the rule the member profile page applies (portal-v2), so the AI search tools and
 * the MCP read tools show what the page shows and nothing more:
 * - the member themselves sees every field;
 * - a viewer without `member.contacts.read` sees none (the page blurs the panel; L0/L1 and Job Aspirants lack it,
 *   which is also the rule the global search email lookup uses);
 * - a directory admin (`directory.admin.full`) sees every field, as the page skips the privacy settings for admins;
 * - anyone else sees a field only when the member's saved settings turn it on (`preferences.show*` truthy), as the
 *   page's `hidePreferences` does. A missing key hides the field: other features save `preferences` with only their
 *   own keys (e.g. `{ showForumBanner: false }`), and the page then hides every contact (LAB-3477 retest);
 * - a member with no saved settings (`preferences` null) shows everything, like the page's default settings.
 */
export const MEMBER_CONTACT_PREFERENCE_KEYS = {
  email: 'showEmail',
  githubHandler: 'showGithubHandle',
  discordHandler: 'showDiscord',
  telegramHandler: 'showTelegram',
  linkedinHandler: 'showLinkedin',
  twitterHandler: 'showTwitter',
  blueskyHandler: 'showBluesky',
} as const;

export type MemberContactField = keyof typeof MEMBER_CONTACT_PREFERENCE_KEYS;

export const MEMBER_PREFERENCE_CONTACT_FIELDS = Object.keys(MEMBER_CONTACT_PREFERENCE_KEYS) as MemberContactField[];

export interface ContactViewer {
  /** The signed-in viewer's member uid; absent for a guest. */
  memberUid?: string;
  /** Viewer holds `member.contacts.read`. */
  canReadContacts: boolean;
  /** Viewer holds `directory.admin.full`. */
  isDirectoryAdmin: boolean;
}

export const GUEST_CONTACT_VIEWER: ContactViewer = Object.freeze({ canReadContacts: false, isDirectoryAdmin: false });

export function contactViewerFromPermissions(
  memberUid: string | undefined,
  permissions: Iterable<string>
): ContactViewer {
  const codes = new Set(permissions);
  return {
    memberUid,
    canReadContacts: codes.has(MEMBER_PERMISSIONS.CONTACTS_READ),
    isDirectoryAdmin: codes.has(ADMIN_PERMISSIONS.DIRECTORY_FULL),
  };
}

/** Resolves the viewer from their effective permissions. Fails closed: a lookup error means no contacts. */
export async function resolveContactViewer(
  accessControl: Pick<AccessControlV2Service, 'getMemberAccess'>,
  memberUid: string | undefined
): Promise<ContactViewer> {
  if (!memberUid) {
    return { ...GUEST_CONTACT_VIEWER };
  }
  try {
    const access = await accessControl.getMemberAccess(memberUid);
    return contactViewerFromPermissions(memberUid, access?.effectivePermissions ?? []);
  } catch {
    return { memberUid, canReadContacts: false, isDirectoryAdmin: false };
  }
}

type ContactOwner = { uid?: unknown; preferences?: unknown };

function isSelf(member: ContactOwner, viewer: ContactViewer): boolean {
  return Boolean(viewer.memberUid) && member.uid === viewer.memberUid;
}

export function canViewMemberContactField(
  member: ContactOwner,
  field: MemberContactField,
  viewer: ContactViewer
): boolean {
  if (isSelf(member, viewer)) return true;
  if (!viewer.canReadContacts) return false;
  if (viewer.isDirectoryAdmin) return true;
  // Settings that were not loaded cannot be checked, so the field stays hidden.
  if (!Object.prototype.hasOwnProperty.call(member, 'preferences')) return false;
  const preferences = member.preferences;
  if (preferences === null || preferences === undefined) return true;
  if (typeof preferences !== 'object' || Array.isArray(preferences)) return false;
  return Boolean((preferences as Record<string, unknown>)[MEMBER_CONTACT_PREFERENCE_KEYS[field]]);
}

/**
 * Returns a copy of one member row with every contact field the viewer may not see set to null. `telegramUid`
 * follows Telegram and `linkedinProfile` (verified LinkedIn handle and profile data) follows LinkedIn. Only the
 * row itself is changed: nested teams carry their own, public, handles.
 */
export function hideMemberContactsForViewer<T extends object>(member: T, viewer: ContactViewer): T {
  const source = member as unknown as Record<string, unknown> & ContactOwner;
  const result: Record<string, unknown> = { ...source };
  for (const field of MEMBER_PREFERENCE_CONTACT_FIELDS) {
    if (field in result && !canViewMemberContactField(source, field, viewer)) {
      result[field] = null;
    }
  }
  if ('telegramUid' in result && !canViewMemberContactField(source, 'telegramHandler', viewer)) {
    result.telegramUid = null;
  }
  if ('linkedinProfile' in result && !canViewMemberContactField(source, 'linkedinHandler', viewer)) {
    result.linkedinProfile = null;
  }
  return result as unknown as T;
}

/**
 * Prisma conditions that match `search` against the contact fields this viewer could see on the member page, so a
 * search cannot reveal that a hidden email or handle belongs to someone. For a viewer who is not an admin, a member
 * matches on a field only when their settings show it explicitly (`show* === true`), the same as the global search
 * email lookup; a member with no saved setting for that field is matched by name and bio only.
 */
export function visibleContactSearchConditions(search: string, viewer: ContactViewer): Prisma.MemberWhereInput[] {
  const conditions: Prisma.MemberWhereInput[] = [];
  for (const field of MEMBER_PREFERENCE_CONTACT_FIELDS) {
    const contains: Prisma.MemberWhereInput = { [field]: { contains: search, mode: 'insensitive' } };
    if (viewer.memberUid) {
      conditions.push({ AND: [{ uid: viewer.memberUid }, contains] });
    }
    if (!viewer.canReadContacts) continue;
    if (viewer.isDirectoryAdmin) {
      conditions.push(contains);
      continue;
    }
    conditions.push({
      AND: [contains, { preferences: { path: [MEMBER_CONTACT_PREFERENCE_KEYS[field]], equals: true } }],
    });
  }
  return conditions;
}
