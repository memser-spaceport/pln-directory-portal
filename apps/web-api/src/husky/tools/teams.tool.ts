import { Injectable } from '@nestjs/common';
import { Prisma, TeamStatus } from '@prisma/client';
import { LogService } from '../../shared/log.service';
import { PrismaService } from '../../shared/prisma.service';
import { tool, CoreTool } from 'ai';
import { z } from 'zod';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../../teams/team-public-visibility';

@Injectable()
export class TeamsTool {
  constructor(private logger: LogService, private prisma: PrismaService) {}

  getTool(isLoggedIn = false): CoreTool {
    return tool({
      description:
        'Search for teams with detailed information including members, projects, technologies, asks, and events',
      parameters: z.object({
        search: z
          .string()
          .describe('Search term to look for in team name, description, members, projects, or asks')
          .optional(),
        isFeatured: z.boolean().describe('Filter by featured status').optional(),
        createdDate: z.string().describe('Filter teams created on or after this date (format: YYYY-MM-DD)').optional(),
        orderBy: z
          .enum(['date', 'members', 'projects'])
          .describe('Sort teams by creation date, member count, or project count')
          .optional(),
      }),
      execute: (args) => this.execute(args, isLoggedIn),
    });
  }

  private async execute(
    args: {
      search?: string;
      isFeatured?: boolean;
      createdDate?: string;
      orderBy?: 'date' | 'members' | 'projects';
    },
    isLoggedIn: boolean
  ) {
    this.logger.info(`Getting teams for args: ${JSON.stringify(args)}`);

    // Deleted or closed teams (INACTIVE) stay out of AI Search for every caller.
    const where: Prisma.TeamWhereInput = { status: { not: TeamStatus.INACTIVE } };

    if (args.search) {
      where.OR = [
        { name: { contains: args.search, mode: 'insensitive' } },
        { shortDescription: { contains: args.search, mode: 'insensitive' } },
        { longDescription: { contains: args.search, mode: 'insensitive' } },
        ...(isLoggedIn
          ? [
              {
                teamMemberRoles: {
                  some: { member: { name: { contains: args.search, mode: 'insensitive' as const } } },
                },
              },
            ]
          : []),
        { maintainingProjects: { some: { name: { contains: args.search, mode: 'insensitive' } } } },
        { contributingProjects: { some: { name: { contains: args.search, mode: 'insensitive' } } } },
        { asks: { some: { title: { contains: args.search, mode: 'insensitive' } } } },
      ];
    }

    if (args.isFeatured !== undefined) where.isFeatured = args.isFeatured;
    if (args.createdDate) {
      where.createdAt = {
        gte: new Date(args.createdDate),
      };
    }

    const teams = await this.prisma.team.findMany({
      // Signed-out callers must not see publicly hidden (L0) teams.
      where: isLoggedIn ? where : { AND: [where, PUBLICLY_VISIBLE_TEAM_WHERE] },
      include: {
        logo: true,
        teamMemberRoles: {
          include: {
            member: true,
          },
        },
        industryTags: true,
        technologies: true,
        maintainingProjects: true,
        contributingProjects: true,
        asks: true,
        eventGuests: {
          include: {
            event: true,
          },
        },
        fundingStage: true,
      },
      orderBy: args.orderBy
        ? {
            ...(args.orderBy === 'date' && { createdAt: 'desc' }),
            ...(args.orderBy === 'members' && { teamMemberRoles: { _count: 'desc' } }),
            ...(args.orderBy === 'projects' && { maintainingProjects: { _count: 'desc' } }),
          }
        : undefined,
      take: 10,
    });

    return teams
      .map((team) => {
        const socialLinks = [
          team.twitterHandler ? `Twitter: ${team.twitterHandler}` : null,
          team.linkedinHandler ? `LinkedIn: ${team.linkedinHandler}` : null,
          team.telegramHandler ? `Telegram: ${team.telegramHandler}` : null,
        ]
          .filter(Boolean)
          .join('\n');

        const members = !isLoggedIn
          ? ''
          : team.teamMemberRoles
              .map((role) => `${role.member.name} (${role.role}) [MemberLink](/members/${role.member.uid})`)
              .join(', ');

        const projects = [
          ...team.maintainingProjects.map((p) => `${p.name} (Maintaining) [ProjectLink](/projects/${p.uid})`),
          ...team.contributingProjects.map((p) => `${p.name} (Contributing) [ProjectLink](/projects/${p.uid})`),
        ].join(', ');

        const asks = team.asks.map((ask) => ask.title).join(', ');

        const events = team.eventGuests
          .map((guest) => {
            const roles: string[] = [];
            if (guest.isHost) roles.push('Host');
            if (guest.isSpeaker) roles.push('Speaker');
            if (guest.isSponsor) roles.push('Sponsor');
            return `${guest.event?.name} (${roles.join(', ')})`;
          })
          .join(', ');

        return `Team ID: ${team.uid}
                [TeamLink](/teams/${team.uid})
                Name: ${team.name}
                Short Description: ${team.shortDescription || 'Not provided'}
                Long Description: ${team.longDescription || 'Not provided'}
                Website: ${team.website || 'Not provided'}
                Blog: ${team.blog || 'Not provided'}
                Office Hours: ${team.officeHours || 'Not provided'}
                Contact Method: ${team.contactMethod || 'Not provided'}
                PLN Friend: ${team.plnFriend ? 'Yes' : 'No'}
                Featured: ${team.isFeatured ? 'Yes' : 'No'}
                Funding Stage: ${team.fundingStage?.title || 'Not specified'}
                Social Links:
                ${socialLinks}
                Industry Tags: ${team.industryTags.map((tag) => tag.title).join(', ')}
                Technologies: ${team.technologies.map((tech) => tech.title).join(', ')}
                ${isLoggedIn ? `Members: ${members || 'None'}` : ''}
                Projects: ${projects || 'None'}
                Asks: ${asks || 'None'}
                Events: ${events || 'None'}
                More Details: ${team.moreDetails || 'Not provided'}`;
      })
      .join('\n\n');
  }
}
