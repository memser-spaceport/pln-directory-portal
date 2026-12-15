import { Prisma } from '@prisma/client';

import { PROTOCOL_LABS_TEAM_UID } from '../team-news/team-news-public-list.config';
import { currentTeamRoleWhere } from './current-team-role-where';
import { investorMemberWhere } from './member-investor-where';
import { researchTeamWhere } from './research-team-where';

export const MEMBER_COLLECTIONS = ['founders', 'researchers', 'investors', 'plStaff'] as const;

export type MemberCollection = typeof MEMBER_COLLECTIONS[number];

const ROLE_WORDS = {
  founders: ['founder'],
  researchers: ['researcher', 'scientist', 'professor'],
} as const;

/** "marketing" contains "market", so one word covers both. */
const MARKET_ROLE_WORD = 'market';

/**
 * The Members page groups. A current role has `endDate` null or not before `now`.
 * Founders and researchers do not use experience titles or project roles, and they leave out
 * current Protocol Labs staff. An unknown value matches nothing extra.
 */
export function memberCollectionWhere(collection: string | undefined, now: Date): Prisma.MemberWhereInput | undefined {
  if (!isMemberCollection(collection)) {
    return undefined;
  }
  if (collection === 'plStaff') {
    return protocolLabsStaffWhere(now);
  }
  if (collection === 'investors') {
    return { AND: [investorMemberWhere(), { NOT: protocolLabsStaffWhere(now) }] };
  }
  if (collection === 'founders') {
    return { AND: [currentRoleMatching(now, ROLE_WORDS.founders), { NOT: protocolLabsStaffWhere(now) }] };
  }
  return {
    AND: [
      {
        OR: [
          currentRoleMatching(now, ROLE_WORDS.researchers, [MARKET_ROLE_WORD]),
          currentRoleOnTeam(now, researchTeamWhere()),
        ],
      },
      { NOT: protocolLabsStaffWhere(now) },
    ],
  };
}

function isMemberCollection(value: string | undefined): value is MemberCollection {
  return (MEMBER_COLLECTIONS as readonly string[]).includes(value ?? '');
}

function currentRoleMatching(
  now: Date,
  words: readonly string[],
  excludedWords: readonly string[] = []
): Prisma.MemberWhereInput {
  const exclusions = excludedWords.map((word) => ({ role: { contains: word, mode: 'insensitive' as const } }));
  return {
    teamMemberRoles: {
      some: {
        AND: [
          currentTeamRoleWhere(now),
          { OR: words.map((word) => ({ role: { contains: word, mode: 'insensitive' as const } })) },
          ...(exclusions.length > 0 ? [{ NOT: { OR: exclusions } }] : []),
        ],
      },
    },
  };
}

function currentRoleOnTeam(now: Date, team: Prisma.TeamWhereInput): Prisma.MemberWhereInput {
  return { teamMemberRoles: { some: { AND: [currentTeamRoleWhere(now), { team }] } } };
}

function protocolLabsStaffWhere(now: Date): Prisma.MemberWhereInput {
  return {
    teamMemberRoles: {
      some: {
        AND: [
          currentTeamRoleWhere(now),
          {
            team: {
              OR: [{ uid: PROTOCOL_LABS_TEAM_UID }, { name: { equals: 'Protocol Labs', mode: 'insensitive' } }],
            },
          },
        ],
      },
    },
  };
}
