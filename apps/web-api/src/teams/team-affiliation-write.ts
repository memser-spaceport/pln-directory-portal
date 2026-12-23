import { TEAM_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { memberHasPermissionCode } from '../utils/constants';
import { buildMultiRelationMapping } from '../utils/helper/helper';

/** The signed-in member who saves the team, as `MembersService.findMemberByEmail` returns it for the token's email. */
export type TeamEditor = { isDirectoryAdmin?: boolean; effectivePermissionCodes?: string[] } | null | undefined;

/** Only Directory Admins set a team's community affiliations (LAB-3763). No known member counts as not an admin. */
export function canSetCommunityAffiliations(editor: TeamEditor): boolean {
  return editor?.isDirectoryAdmin === true;
}

/**
 * The `communityAffiliations` part of a team create or update (LAB-3763). For anyone but a Directory Admin it is
 * undefined, whatever the request holds: a new team gets no affiliations and an existing team keeps its own.
 * An admin's request without a list keeps them too, because not every team form sends the field (LAB-3765). An empty
 * list removes them all.
 */
export function communityAffiliationsWrite(editor: TeamEditor, teamData: unknown, type: string) {
  if (!canSetCommunityAffiliations(editor)) return undefined;
  if (!Array.isArray((teamData as { communityAffiliations?: unknown }).communityAffiliations)) return undefined;
  return buildMultiRelationMapping('communityAffiliations', teamData, type);
}

/**
 * Directory Admins and members with `team.priority.read` set a team's membership sources (LAB-3771): the people the
 * frontend shows the field to in the team forms.
 */
export function canSetMembershipSources(editor: TeamEditor): boolean {
  if (!editor) return false;
  return editor.isDirectoryAdmin === true || memberHasPermissionCode(editor, TEAM_PERMISSIONS.PRIORITY_READ);
}

/**
 * The `membershipSources` part of a team create or update (LAB-3771), with the same rules for a missing and an empty
 * list as `communityAffiliationsWrite`. The team form sends an empty list for a lead who does not see the field.
 */
export function membershipSourcesWrite(editor: TeamEditor, teamData: unknown, type: string) {
  if (!canSetMembershipSources(editor)) return undefined;
  if (!Array.isArray((teamData as { membershipSources?: unknown }).membershipSources)) return undefined;
  return buildMultiRelationMapping('membershipSources', teamData, type);
}
