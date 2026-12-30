/**
 * LAB-3814: what each role on a team opens. This is the one list to edit when an answer changes; the checks ask for a
 * right, not for a mark. A directory admin passes a right by the rule of the caller, not by this list.
 *
 * Not here, because only the lead mark opens them: the applicants of the team and their CVs, the suggested candidates,
 * the Candidates page, deleting a project, and every email that goes to team leads.
 */
export type TeamStanding = 'member' | 'admin' | 'lead';

export type TeamRight =
  | 'editTeam'
  | 'manageMembers'
  | 'manageAttendance'
  | 'manageJobs'
  | 'changeRoles'
  | 'makeTeamAdmin'
  | 'setApplicantEmail';

const TEAM_RIGHTS: Record<TeamRight, readonly TeamStanding[]> = {
  editTeam: ['lead', 'admin'],
  // A Team Admin edits and removes ordinary members only: see `TeamRolesService.planRoleChanges`.
  manageMembers: ['lead', 'admin'],
  manageAttendance: ['lead', 'admin'],
  manageJobs: ['lead', 'admin'],
  // Every other change of a role: a lead mark, and any change to a lead or to a Team Admin.
  changeRoles: ['lead'],
  // Makes an ordinary member a Team Admin, by hand or by answering their request.
  makeTeamAdmin: ['lead', 'admin'],
  // Applications go to these addresses, so who sets them decides who reads the applicants.
  setApplicantEmail: ['lead'],
};

/**
 * Team fields that only a Directory Admin sets (LAB-3818). A save by anyone else leaves them as they are, without an
 * error: the team page sends `status` and `priority` back with every section. A team created by anyone else gets the
 * defaults.
 */
export const DIRECTORY_ADMIN_TEAM_FIELDS = ['status', 'tier', 'priority', 'plnFriend', 'airtableRecId'] as const;

/** The marks of a Team Lead. A write that raises an existing row to lead uses both: a row never has the two marks. */
export const LEAD_MARKS = { teamLead: true, teamAdmin: false } as const;

export type TeamRoleMarks = { teamLead?: boolean | null; teamAdmin?: boolean | null; endDate?: Date | null };

export const TEAM_ROLE_ROW_SELECT = { teamLead: true, teamAdmin: true, endDate: true } as const;

/** The role a stored row gives, or null for none. A mark counts only while the member is on the team. */
export function teamStanding(row: TeamRoleMarks | null | undefined, now = new Date()): TeamStanding | null {
  if (!row) return null;
  if (row.endDate && row.endDate <= now) return null;
  if (row.teamLead) return 'lead';
  return row.teamAdmin ? 'admin' : 'member';
}

/** What to write to make a stored row a lead's. A role that has ended starts again; an end date to come stays. */
export function leadMarksFor(row: TeamRoleMarks) {
  return teamStanding(row) ? LEAD_MARKS : { ...LEAD_MARKS, endDate: null };
}

export function opensTeamRight(standing: TeamStanding | null, right: TeamRight): boolean {
  return standing !== null && TEAM_RIGHTS[right].includes(standing);
}

/** The teams where these rows make the member a Team Admin: `adminTeams` in the user info, next to `leadingTeams`. */
export function adminTeamUids(rows: (TeamRoleMarks & { teamUid: string })[] | null | undefined): string[] {
  return (rows ?? []).filter((row) => teamStanding(row) === 'admin').map((row) => row.teamUid);
}

/** The teams these rows make the member a Team Lead of: `leadingTeams` in the user info. */
export function leadingTeamUids(rows: (TeamRoleMarks & { teamUid: string })[] | null | undefined): string[] {
  return (rows ?? []).filter((row) => teamStanding(row) === 'lead').map((row) => row.teamUid);
}

type TeamUser = { isDirectoryAdmin?: boolean; leadingTeams?: string[]; adminTeams?: string[] } | null | undefined;

/** Whether a signed-in member, as `findMemberByEmail` gives them, has the right on the team. Directory admins do. */
export function userHasTeamRight(user: TeamUser, teamUid: string, right: TeamRight): boolean {
  if (user?.isDirectoryAdmin) return true;
  if (user?.leadingTeams?.includes(teamUid)) return opensTeamRight('lead', right);
  return !!user?.adminTeams?.includes(teamUid) && opensTeamRight('admin', right);
}
