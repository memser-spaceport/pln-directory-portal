import { Prisma } from '@prisma/client';

import { researchTeamFocusAreaWhere } from './research-team-focus-area-where';

/** The `researchFocusAreas` members-search filter. No titles adds no filter. */
export function researchFocusAreasWhere(
  value: string[] | string | undefined,
  now: Date
): Prisma.MemberWhereInput | undefined {
  const titles = toTitles(value);
  if (titles.length === 0) {
    return undefined;
  }
  return researchTeamFocusAreaWhere(titles, now);
}

// A query param given once arrives as a plain string.
function toTitles(value: string[] | string | undefined): string[] {
  const values = value === undefined ? [] : [value].flat();
  return values.map((title) => title.trim()).filter(Boolean);
}
