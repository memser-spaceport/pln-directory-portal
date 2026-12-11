import { Prisma } from '@prisma/client';

// Priorities are 1..5 or NA (any case); NA is stored as 99.
export function teamPriorityWhere(prioritiesCsv?: string): Prisma.TeamWhereInput {
  if (!prioritiesCsv) {
    return {};
  }
  const priorities = prioritiesCsv
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map(toPriority)
    .filter((priority): priority is number => priority !== undefined);
  if (priorities.length === 0) {
    return {};
  }
  return { priority: { in: priorities } };
}

function toPriority(token: string) {
  if (token.toLowerCase() === 'na') {
    return 99;
  }
  const n = Number(token);
  return !Number.isNaN(n) && n >= 1 && n <= 5 ? n : undefined;
}
