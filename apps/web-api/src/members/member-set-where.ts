import { Prisma } from '@prisma/client';

import { memberCollectionWhere } from './member-collection-where';
import { recentMemberWhere } from './member-recent-where';
import { directoryListedMemberWhere } from './member-visibility';

/** A Members collection, plus New this month (`recent`). */
export const MEMBER_SET_SOURCES = ['founders', 'investors', 'researchers', 'plStaff', 'recent'] as const;

export type MemberSetSource = typeof MEMBER_SET_SOURCES[number];

export function isMemberSetSource(value: string | undefined): value is MemberSetSource {
  return (MEMBER_SET_SOURCES as readonly string[]).includes(value ?? '');
}

/**
 * The member set a collection header counts.
 * Teams and Projects reuse it so a count opens the same records.
 * Built from the leaf wheres so the teams module does not import `memberSearchWhere`.
 */
export function memberSetWhere(source: string | undefined, now = new Date()): Prisma.MemberWhereInput | undefined {
  if (!isMemberSetSource(source)) {
    return undefined;
  }
  if (source === 'recent') {
    return { AND: [directoryListedMemberWhere(), recentMemberWhere()] };
  }
  const collection = memberCollectionWhere(source, now);
  if (!collection) {
    return undefined;
  }
  return { AND: [directoryListedMemberWhere(), collection] };
}
