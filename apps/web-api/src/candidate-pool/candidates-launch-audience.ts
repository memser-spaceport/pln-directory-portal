import { TeamStatus, type MemberApprovalState, type Prisma } from '@prisma/client';
import { portfolioTeamRoleWhere } from '../intro-requests/intro-requester-where';
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';

/**
 * Who the Candidates launch announcement is for (LAB-3725): the leads and founders of the selected teams. The launch
 * email (LAB-3728) and the in-app modal (LAB-3729) both use it, through `CandidatesLaunchAudienceService`. It does not
 * decide who can open the Candidates page (`CandidatePoolService`: team leads and Directory Admins).
 *
 * Reasons that only stop an email (no address, opted out, already sent) are not here: `ActivationEmailService` checks
 * them, and an opted-out lead still sees the modal. A leaf file.
 */

/**
 * A current role on one of the selected teams. Today: every PL Portfolio team that is not deleted (status INACTIVE, as in
 * `GET /v1/teams/:uid`). Which teams get the announcement is open with the product owner (LAB-3725 Q1): to change it,
 * change this rule. `AND`, not a spread: `portfolioTeamRoleWhere` has its own `team` key (the affiliation) and its own
 * `OR` (the end date), and a second `team` key would replace the affiliation.
 */
export function candidatesLaunchTeamRoleWhere(now: Date): Prisma.TeamMemberRoleWhereInput {
  return { AND: [portfolioTeamRoleWhere(now), { team: { status: { not: TeamStatus.INACTIVE } } }] };
}

/**
 * "Founder", "Co-Founder", "cofounder", "FOUNDER & CEO", ... in a role title. Members type their own title, so a match is
 * not verified: the dry run marks the people it alone brings in (`founderOnly`).
 */
const FOUNDER_TITLE = 'founder';

const LEAD_OR_FOUNDER: Prisma.TeamMemberRoleWhereInput[] = [
  { teamLead: true },
  { role: { contains: FOUNDER_TITLE, mode: 'insensitive' } },
];

/**
 * A role that puts its member in the audience. `AND`, not a spread: the team rule has its own `OR` for the end date, and
 * a second `OR` key would replace it and let ended roles in.
 */
export function candidatesLaunchRoleWhere(now: Date): Prisma.TeamMemberRoleWhereInput {
  return { AND: [candidatesLaunchTeamRoleWhere(now), { OR: LEAD_OR_FOUNDER }] };
}

/** Who gets the email and the modal: the lead mark on a current role on a selected team. A founder title is not enough. */
export function candidatesLaunchRecipientWhere(now: Date): Prisma.MemberWhereInput {
  return candidatesLaunchMemberWhere(now, { AND: [candidatesLaunchTeamRoleWhere(now), { teamLead: true }] });
}

/** The dry-run list: a live, approved person with at least one such role. */
export function candidatesLaunchMemberWhere(
  now: Date,
  role: Prisma.TeamMemberRoleWhereInput = candidatesLaunchRoleWhere(now)
): Prisma.MemberWhereInput {
  return {
    deletedAt: null,
    isServiceAccount: false,
    memberApproval: { state: { in: [...M1_APPROVED_STATES] as MemberApprovalState[] } },
    teamMemberRoles: { some: role },
    // As every other activation email. `not` alone would drop members with no access level.
    OR: [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }],
  };
}

export type CandidatesLaunchReason = 'lead' | 'founder';

/** Why a role that matches `candidatesLaunchRoleWhere` does: the TypeScript twin of `LEAD_OR_FOUNDER`. */
export function candidatesLaunchReasons(role: { teamLead: boolean; role: string | null }): CandidatesLaunchReason[] {
  return [
    ...(role.teamLead ? (['lead'] as const) : []),
    ...(role.role?.toLowerCase().includes(FOUNDER_TITLE) ? (['founder'] as const) : []),
  ];
}
