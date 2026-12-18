import { Prisma } from '@prisma/client';

import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** New this month: members created in the window, without Job Aspirants, who join only to look for a role. */
export function recentMemberWhere(): Prisma.MemberWhereInput {
  const days = parseInt(process.env.RECENT_RECORD_DURATION_IN_DAYS || '30');
  return {
    createdAt: {
      gte: new Date(Date.now() - days * DAY_IN_MS),
    },
    NOT: { policyAssignmentsV2: { some: { policy: { code: JOB_ASPIRANT_POLICY_CODE } } } },
  };
}
