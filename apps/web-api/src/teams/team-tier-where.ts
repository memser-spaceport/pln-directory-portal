import { Prisma } from '@prisma/client';

export function teamTierWhere(tiersCsv?: string): Prisma.TeamWhereInput {
  if (!tiersCsv) {
    return {};
  }
  const tiers = tiersCsv
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map((n) => Number(n))
    .filter((n) => !Number.isNaN(n));
  if (tiers.length === 0) {
    return {};
  }
  return { tier: { in: tiers } };
}
