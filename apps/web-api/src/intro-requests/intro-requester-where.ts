import type { Prisma } from '@prisma/client';
import { PL_INFRA_POLICY_CODE } from '../pl-infra-members/pl-infra-members.constants';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';

/**
 * Who may send an intro request (C3, the LabOS agent `draft_intro` and the team page's "Request an intro" button): a
 * member with a current role on a PL Portfolio team, or with the PL Infra policy. A leaf file, so an email that offers
 * "Request an intro" (T2, LAB-3625) can apply the same rule without loading `IntroRequestsService`.
 */

/** A current role (no end date, or one not passed yet) on a PL Portfolio team. */
export function portfolioTeamRoleWhere(now: Date): Prisma.TeamMemberRoleWhereInput {
  return {
    OR: [{ endDate: null }, { endDate: { gte: now } }],
    team: { communityAffiliations: { some: { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION } } },
  };
}

/** An assignment of the PL Infra policy. */
export const PL_INFRA_POLICY_ASSIGNMENT_WHERE: Prisma.PolicyAssignmentWhereInput = {
  policy: { code: PL_INFRA_POLICY_CODE },
};
