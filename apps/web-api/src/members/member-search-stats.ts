import { Prisma, ProjectStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { countedMemberProjectsWhere, countedMemberTeamsWhere } from './collection-count-where';

type StatsPrisma = Pick<PrismaService, 'member' | 'team' | 'project'>;

export async function memberSearchStats(prisma: StatsPrisma, where: Prisma.MemberWhereInput) {
  const [members, officeHours, teams, projects] = await Promise.all([
    prisma.member.count({ where }),
    prisma.member.aggregate({ where, _sum: { scheduleMeetingCount: true } }),
    prisma.team.count({ where: countedMemberTeamsWhere(where) }),
    prisma.project.count({ where: { isDeleted: false, status: ProjectStatus.ACTIVE, ...countedMemberProjectsWhere(where) } }),
  ]);
  return {
    members,
    teams,
    officeHoursHeld: officeHours._sum.scheduleMeetingCount ?? 0,
    projects,
  };
}
