import { TeamStatus, type MemberApprovalState, type Prisma } from '@prisma/client';
import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';
import { portfolioTeamRoleWhere } from '../intro-requests/intro-requester-where';
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';

/**
 * Who the Candidates page and its launch announcement are for: live, approved members who are not Job Aspirants
 * (`announcedMemberWhere`) and have a qualifying role (`candidatesRoleWhere`) or the admin Candidates flag
 * (`canViewCandidates`). The page (`CandidatePoolService`), the launch email (LAB-3728) and the in-app modal
 * (LAB-3729) all use that rule, so nobody gets an email to a page that refuses them. The page also opens to every
 * Directory Admin.
 *
 * Reasons that only stop an email (no address, opted out, already sent) are not here: `ActivationEmailService` checks
 * them, and an opted-out person still sees the modal. A leaf file.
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

export type CandidatesLaunchReason = 'lead' | 'founder' | 'recruiter';

/** "Founder", "Co-Founder", "cofounder", "FOUNDER & CEO", ... in a role title. */
const FOUNDER_TITLE = ['founder'];

/** "Recruiter", "Recruiting Lead", "Hiring Manager", "Head of Talent", ... in a role title (LAB-3743). */
const RECRUITER_TITLE = ['recruit', 'hiring', 'talent'];

/** Role title words, matched anywhere in the title in any case. Members type their own title, so a match is not verified. */
const TITLE_WORDS: Record<Exclude<CandidatesLaunchReason, 'lead'>, string[]> = {
  founder: FOUNDER_TITLE,
  recruiter: RECRUITER_TITLE,
};

/** Every reason, in the order they are shown. */
const REASONS: readonly CandidatesLaunchReason[] = ['lead', 'founder', 'recruiter'];

/** The shared rule about roles: a current role on a selected (live PL Portfolio) team with the team lead mark. */
export function candidatesRoleWhere(now: Date): Prisma.TeamMemberRoleWhereInput {
  return { AND: [candidatesLaunchTeamRoleWhere(now), { teamLead: true }] };
}

/**
 * The roles that open the Candidates page to a member: the same role and member rules as `candidatesLaunchRecipientWhere`,
 * read from the role's side.
 */
export function candidatesPageRoleWhere(memberUid: string, now: Date): Prisma.TeamMemberRoleWhereInput {
  return { AND: [{ memberUid, member: announcedMemberWhere() }, candidatesRoleWhere(now)] };
}

/** An assignment of the Job Aspirant policy. */
export const JOB_ASPIRANT_ASSIGNMENT_WHERE: Prisma.PolicyAssignmentWhereInput = {
  policy: { code: JOB_ASPIRANT_POLICY_CODE },
};

/** A live, approved person. */
function approvedMemberWhere(): Prisma.MemberWhereInput {
  return {
    deletedAt: null,
    isServiceAccount: false,
    memberApproval: { state: { in: [...M1_APPROVED_STATES] as MemberApprovalState[] } },
    // As every other activation email. `not` alone would drop members with no access level.
    OR: [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }],
  };
}

/** The same, and not a Job Aspirant, also with the lead mark (LAB-3743). `none` is true for a member with no policy assignments. */
export function announcedMemberWhere(): Prisma.MemberWhereInput {
  return { ...approvedMemberWhere(), policyAssignmentsV2: { none: JOB_ASPIRANT_ASSIGNMENT_WHERE } };
}

/** An admin-granted Candidates flag, with the same member rules as a lead. */
export function candidatesFlagMemberWhere(memberUid: string): Prisma.MemberWhereInput {
  return { uid: memberUid, canViewCandidates: true, ...announcedMemberWhere() };
}

/** A lead role, or the admin Candidates flag. `AND` keeps the access-level `OR` of the member rule. */
export function candidatesLaunchAudienceWhere(now: Date): Prisma.MemberWhereInput {
  return {
    OR: [{ teamMemberRoles: { some: candidatesRoleWhere(now) } }, { canViewCandidates: true }],
  };
}

/** Who gets the email and the modal, and, with the Directory Admins, who opens the page. */
export function candidatesLaunchRecipientWhere(now: Date): Prisma.MemberWhereInput {
  return { AND: [announcedMemberWhere(), candidatesLaunchAudienceWhere(now)] };
}

/** The dry-run list: the people who get it, and the Job Aspirants with a qualifying role or the flag. */
export function candidatesLaunchMemberWhere(now: Date): Prisma.MemberWhereInput {
  return { AND: [approvedMemberWhere(), candidatesLaunchAudienceWhere(now)] };
}

/** The reasons a role shows: the team lead mark, and a founder or recruiting title. */
export function candidatesLaunchReasons(role: { teamLead: boolean; role: string | null }): CandidatesLaunchReason[] {
  const title = role.role?.toLowerCase() ?? '';
  return REASONS.filter((reason) =>
    reason === 'lead' ? role.teamLead : TITLE_WORDS[reason].some((word) => title.includes(word))
  );
}
