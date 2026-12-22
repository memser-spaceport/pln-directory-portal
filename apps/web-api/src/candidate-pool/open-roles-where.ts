import type { Prisma } from '@prisma/client';
import { HIDDEN_JOB_OPENING_STATUSES } from '../job-openings/job-openings-query.service';

/**
 * The open roles of these teams, as the Candidates page counts them: live, published and not taken down by a team lead.
 * The page (`CandidatePoolService`) and the Candidates launch email (LAB-3738, which also leaves out board-group roles)
 * share it, so the email never says a team has open roles that the page does not show. Not `isLiveOpening` (`job-match.logic.ts`), which ignores `inactiveAt`.
 */
export function openRolesWhere(teamUids: string[]): Prisma.JobOpeningWhereInput {
  return {
    teamUid: { in: teamUids },
    inactiveAt: null,
    publishedAt: { not: null },
    status: { notIn: HIDDEN_JOB_OPENING_STATUSES },
  };
}
