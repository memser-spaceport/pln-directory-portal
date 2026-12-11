import { Prisma } from '@prisma/client';
import { DAY_IN_MS } from '../constants/time';

export function recentTeamWhere(): Prisma.TeamWhereInput {
  const days = parseInt(process.env.RECENT_RECORD_DURATION_IN_DAYS || '30');
  return {
    createdAt: {
      gte: new Date(Date.now() - days * DAY_IN_MS),
    },
  };
}
