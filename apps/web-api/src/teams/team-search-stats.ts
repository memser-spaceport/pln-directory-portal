import { Prisma, ProjectStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { DAY_IN_MS } from '../constants/time';
import { directoryListedMemberWhere } from '../members/member-visibility';
import { TEAM_STATS_NEWS_WINDOW_DAYS } from './team-search-stats.constants';

interface Input {
  prisma: Pick<PrismaService, 'team' | 'member' | 'project' | 'teamNewsItem'>;
  where: Prisma.TeamWhereInput;
  now: Date;
}

/** Counts for the teams `where` matches: current listed members, active projects they maintain or help, recent posts. */
export async function teamSearchStats(input: Input) {
  const { prisma, where, now } = input;
  const [teams, members, projects, postsThisMonth] = await Promise.all([
    prisma.team.count({ where }),
    prisma.member.count({
      where: {
        AND: [
          directoryListedMemberWhere(),
          { teamMemberRoles: { some: { team: where, OR: [{ endDate: null }, { endDate: { gte: now } }] } } },
        ],
      },
    }),
    prisma.project.count({
      where: {
        isDeleted: false,
        status: ProjectStatus.ACTIVE,
        OR: [{ maintainingTeam: where }, { contributingTeams: { some: where } }],
      },
    }),
    prisma.teamNewsItem.count({
      where: {
        team: where,
        eventDate: { gte: new Date(now.getTime() - TEAM_STATS_NEWS_WINDOW_DAYS * DAY_IN_MS), lte: now },
      },
    }),
  ]);
  return { teams, members, projects, postsThisMonth };
}
