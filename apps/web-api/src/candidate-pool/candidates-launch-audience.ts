import { TeamStatus, type MemberApprovalState, type Prisma } from '@prisma/client';
import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';
import { portfolioTeamRoleWhere } from '../intro-requests/intro-requester-where';
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';

/**
 * Who the Candidates page and its launch announcement are for (LAB-3725, LAB-3743). `candidatesRoleWhere` is the one rule
 * about roles: the page (`CandidatePoolService`), the launch email (LAB-3728) and the in-app modal (LAB-3729) all use it,
 * so nobody gets an email to a page that refuses them.
 *
 * The announcement goes to the people with such a role on a selected team who are not Job Aspirants. The page also opens
 * to Directory Admins, and to every current team lead: also of a deleted team, and also a Job Aspirant.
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

/** Every reason, in the order they are shown. Each one alone is enough. */
const REASONS: readonly CandidatesLaunchReason[] = ['lead', 'founder', 'recruiter'];

/** A founder or recruiting title. */
const TITLE_WHERE: Prisma.TeamMemberRoleWhereInput = {
  OR: Object.values(TITLE_WORDS)
    .flat()
    .map((word) => ({ role: { contains: word, mode: 'insensitive' } })),
};

/**
 * The shared rule: a current role with the team lead mark on a PL Portfolio team, or with a founder or recruiting title on
 * a selected (live) one. `AND`, not a spread: the team rule has its own `OR` for the end date, and a second `OR` key would
 * replace it and let ended roles in.
 */
export function candidatesRoleWhere(now: Date): Prisma.TeamMemberRoleWhereInput {
  return {
    OR: [
      { AND: [portfolioTeamRoleWhere(now), { teamLead: true }] },
      { AND: [candidatesLaunchTeamRoleWhere(now), TITLE_WHERE] },
    ],
  };
}

/** The same role on a selected team: what the announcement and its dry-run list count. */
export function candidatesLaunchRoleWhere(now: Date): Prisma.TeamMemberRoleWhereInput {
  return { AND: [candidatesRoleWhere(now), candidatesLaunchTeamRoleWhere(now)] };
}

/**
 * The roles that open the Candidates page to a member. The lead mark is enough by itself. A title is typed by the member
 * and the page shows other people's CVs, so it opens the page only for a member the announcement could go to: live,
 * approved and not a Job Aspirant.
 */
export function candidatesPageRoleWhere(memberUid: string, now: Date): Prisma.TeamMemberRoleWhereInput {
  return {
    AND: [{ memberUid }, candidatesRoleWhere(now), { OR: [{ teamLead: true }, { member: announcedMemberWhere() }] }],
  };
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

/** The same, and not a Job Aspirant (LAB-3743). `none` is true for a member with no policy assignments. */
function announcedMemberWhere(): Prisma.MemberWhereInput {
  return { ...approvedMemberWhere(), policyAssignmentsV2: { none: JOB_ASPIRANT_ASSIGNMENT_WHERE } };
}

/** Who gets the email and the modal: a qualifying role, and not a Job Aspirant, also with the lead mark (LAB-3743). */
export function candidatesLaunchRecipientWhere(now: Date): Prisma.MemberWhereInput {
  return { ...announcedMemberWhere(), teamMemberRoles: { some: candidatesLaunchRoleWhere(now) } };
}

/** The dry-run list: the people who get it, and the Job Aspirants with a qualifying role. */
export function candidatesLaunchMemberWhere(now: Date): Prisma.MemberWhereInput {
  return { ...approvedMemberWhere(), teamMemberRoles: { some: candidatesLaunchRoleWhere(now) } };
}

/** Why a role that matches `candidatesLaunchRoleWhere` does: the TypeScript twin of the lead mark and `TITLE_WHERE`. */
export function candidatesLaunchReasons(role: { teamLead: boolean; role: string | null }): CandidatesLaunchReason[] {
  const title = role.role?.toLowerCase() ?? '';
  return REASONS.filter((reason) =>
    reason === 'lead' ? role.teamLead : TITLE_WORDS[reason].some((word) => title.includes(word))
  );
}
