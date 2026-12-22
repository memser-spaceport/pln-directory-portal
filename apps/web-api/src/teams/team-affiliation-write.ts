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
 */
export function communityAffiliationsWrite(editor: TeamEditor, teamData: unknown, type: string) {
  if (!canSetCommunityAffiliations(editor)) return undefined;
  return buildMultiRelationMapping('communityAffiliations', teamData, type);
}
