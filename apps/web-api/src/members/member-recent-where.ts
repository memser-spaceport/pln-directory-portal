import { Prisma } from '@prisma/client';

const DAY_IN_MS = 24 * 60 * 60 * 1000;

export function recentMemberWhere(): Prisma.MemberWhereInput {
  const days = parseInt(process.env.RECENT_RECORD_DURATION_IN_DAYS || '30');
  return {
    createdAt: {
      gte: new Date(Date.now() - days * DAY_IN_MS),
    },
  };
}
