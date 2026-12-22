import { TeamStatus, type MemberApprovalState, type Prisma } from '@prisma/client';
import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';
import { portfolioTeamRoleWhere } from '../intro-requests/intro-requester-where';
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';

/**
 * Who the Candidates launch announcement is for (LAB-3725): the leads of the selected teams who are
 * not Job Aspirants. The launch email (LAB-3728) and the in-app modal (LAB-3729) both use it, through
 * `CandidatesLaunchAudienceService`. It does not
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

/** Every reason that puts a person in the dry-run list, in the order they are shown. */
const LISTED_REASONS: readonly CandidatesLaunchReason[] = ['lead', 'founder', 'recruiter'];

/**
 * The reasons that get the email and the modal. A role title alone does not, until the product owner decides (LAB-3743):
 * to let titles qualify, add 'founder' and 'recruiter' here. Open the Candidates page to them first
 * (`CandidatePoolService`, the lead mark only), or the email's button leads to a page that refuses them.
 */
const SENDING_REASONS: readonly CandidatesLaunchReason[] = ['lead'];

/**
 * A current role on a selected team that qualifies for one of the reasons. `AND`, not a spread: the team rule has its own
 * `OR` for the end date, and a second `OR` key would replace it and let ended roles in.
 */
export function candidatesLaunchRoleWhere(
  now: Date,
  reasons: readonly CandidatesLaunchReason[] = LISTED_REASONS
): Prisma.TeamMemberRoleWhereInput {
  return { AND: [candidatesLaunchTeamRoleWhere(now), { OR: reasons.flatMap(reasonWhere) }] };
}

function reasonWhere(reason: CandidatesLaunchReason): Prisma.TeamMemberRoleWhereInput[] {
  if (reason === 'lead') return [{ teamLead: true }];
  return TITLE_WORDS[reason].map((word) => ({ role: { contains: word, mode: 'insensitive' } }));
}

/** An assignment of the Job Aspirant policy. */
export const JOB_ASPIRANT_ASSIGNMENT_WHERE: Prisma.PolicyAssignmentWhereInput = {
  policy: { code: JOB_ASPIRANT_POLICY_CODE },
};

/**
 * Who gets the email and the modal: a role with a sending reason, and not a Job Aspirant, also with the lead mark
 * (LAB-3743). `none` is true for a member with no policy assignments.
 */
export function candidatesLaunchRecipientWhere(now: Date): Prisma.MemberWhereInput {
  return {
    ...candidatesLaunchMemberWhere(now, candidatesLaunchRoleWhere(now, SENDING_REASONS)),
    policyAssignmentsV2: { none: JOB_ASPIRANT_ASSIGNMENT_WHERE },
  };
}

/** The dry-run list: a live, approved person with at least one qualifying role, Job Aspirants included. */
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

/** Why a role that matches `candidatesLaunchRoleWhere` does: the TypeScript twin of `reasonWhere`. */
export function candidatesLaunchReasons(role: { teamLead: boolean; role: string | null }): CandidatesLaunchReason[] {
  const title = role.role?.toLowerCase() ?? '';
  return LISTED_REASONS.filter((reason) =>
    reason === 'lead' ? role.teamLead : TITLE_WORDS[reason].some((word) => title.includes(word))
  );
}

/** Do these reasons get the email and the modal? The TypeScript twin of the role part of the recipient rule. */
export function candidatesLaunchSends(reasons: CandidatesLaunchReason[]): boolean {
  return reasons.some((reason) => SENDING_REASONS.includes(reason));
}
