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

// A query param given once arrives as a plain string; `key[x]=y` arrives as an object and is dropped.
function toTitles(value: string[] | string | undefined): string[] {
  const values: unknown[] = value === undefined ? [] : [value].flat();
  return values
    .filter((title): title is string => typeof title === 'string')
    .map((title) => title.trim())
    .filter(Boolean);
}
