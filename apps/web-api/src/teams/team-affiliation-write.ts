import { buildMultiRelationMapping } from '../utils/helper/helper';

/** The signed-in member who saves the team, as `MembersService.findMemberByEmail` returns it for the token's email. */
export type TeamEditor = { isDirectoryAdmin?: boolean } | null | undefined;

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
