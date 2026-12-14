import { Prisma, TeamStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../teams/team-public-visibility';

type StatsPrisma = Pick<PrismaService, 'member' | 'team' | 'project'>;

export async function memberSearchStats(prisma: StatsPrisma, where: Prisma.MemberWhereInput) {
  const [members, officeHours, teams, projects] = await Promise.all([
    prisma.member.count({ where }),
    prisma.member.aggregate({ where, _sum: { scheduleMeetingCount: true } }),
    prisma.team.count({
      where: {
        AND: [
          PUBLICLY_VISIBLE_TEAM_WHERE,
          { status: { not: TeamStatus.INACTIVE } },
          { teamMemberRoles: { some: { mainTeam: true, member: where } } },
        ],
      },
    }),
    prisma.project.count({ where: { isDeleted: false, contributions: { some: { member: where } } } }),
  ]);
  return {
    members,
    teams,
    officeHoursHeld: officeHours._sum.scheduleMeetingCount ?? 0,
    projects,
  };
}
