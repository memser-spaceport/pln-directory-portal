import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { LogService } from '../../shared/log.service';
import { PrismaService } from '../../shared/prisma.service';
import { tool, CoreTool } from 'ai';
import { z } from 'zod';
import { AccessControlV2Service } from '../../access-control-v2/services/access-control-v2.service';
import {
  canViewMemberContactField,
  ContactViewer,
  MemberContactField,
  resolveContactViewer,
  visibleContactSearchConditions,
} from '../../members/member-contact-visibility';
import { HuskyAuthContext } from './husky-auth-context';

/** Social handles the tool lists, in order. Email is never listed. */
const SOCIAL_LINK_FIELDS: ReadonlyArray<[MemberContactField, string]> = [
  ['githubHandler', 'GitHub'],
  ['discordHandler', 'Discord'],
  ['twitterHandler', 'Twitter'],
  ['linkedinHandler', 'LinkedIn'],
  ['blueskyHandler', 'Bluesky'],
  ['telegramHandler', 'Telegram'],
];

@Injectable()
export class MembersTool {
  constructor(
    private logger: LogService,
    private prisma: PrismaService,
    private accessControl: AccessControlV2Service
  ) {}

  getTool(auth: HuskyAuthContext): CoreTool {
    return tool({
      description:
        'Search for members with detailed information including teams, projects, asks, experiences, and interactions',
      parameters: z.object({
        search: z.string().describe('Search term to look for in member name or bio').optional(),
        isVerified: z.boolean().describe('Filter by verified status').optional(),
        isFeatured: z.boolean().describe('Filter by featured status').optional(),
        openToWork: z.boolean().describe('Filter by open to work status').optional(),
        plnFriend: z.boolean().describe('Filter by PLN friend status').optional(),
        orderBy: z
          .enum(['name', 'date', 'plnStartDate'])
          .describe('Sort members by name, creation date, or PLN start date')
          .optional(),
      }),
      execute: (args) => this.execute(args, auth),
    });
  }

  private async execute(
    args: {
      search?: string;
      isVerified?: boolean;
      isFeatured?: boolean;
      openToWork?: boolean;
      plnFriend?: boolean;
      orderBy?: 'name' | 'date' | 'plnStartDate';
    },
    auth: HuskyAuthContext
  ) {
    this.logger.info(`Getting members for args: ${JSON.stringify(args)}`);
    const { isLoggedIn } = auth;
    // LAB-3477: contacts follow the member page rule for this viewer (member-contact-visibility.ts).
    const viewer: ContactViewer = await resolveContactViewer(
      this.accessControl,
      isLoggedIn ? auth.memberUid : undefined
    );

    const where: Prisma.MemberWhereInput = {};

    if (args.search) {
      // Email and handles match only where this viewer could see them, so a search cannot probe hidden contacts.
      where.OR = [
        { name: { contains: args.search, mode: 'insensitive' } },
        { bio: { contains: args.search, mode: 'insensitive' } },
        ...visibleContactSearchConditions(args.search, viewer),
      ];
    }

    if (args.isVerified !== undefined) where.isVerified = args.isVerified;
    if (args.isFeatured !== undefined) where.isFeatured = args.isFeatured;
    if (args.openToWork !== undefined) where.openToWork = args.openToWork;
    if (args.plnFriend !== undefined) where.plnFriend = args.plnFriend;
    const members = await this.prisma.member.findMany({
      where: {
        ...where,
        isServiceAccount: false,
        memberApproval: { state: { in: ['APPROVED'] } },
      },
      include: {
        image: true,
        location: true,
        skills: true,
        teamMemberRoles: {
          include: {
            team: true,
          },
        },
        createdProjects: true,
        projectContributions: {
          include: {
            project: true,
          },
        },
        closedAsks: true,
        interactions: {
          include: {
            targetMember: true,
          },
        },
        targetInteractions: {
          include: {
            sourceMember: true,
          },
        },
        experiences: true,
      },
      orderBy: args.orderBy
        ? {
            ...(args.orderBy === 'name' && { name: 'asc' }),
            ...(args.orderBy === 'date' && { createdAt: 'desc' }),
            ...(args.orderBy === 'plnStartDate' && { plnStartDate: 'desc' }),
          }
        : undefined,
      take: 10,
    });

    return members
      .map((member) => {
        const socialLinks = SOCIAL_LINK_FIELDS.map(([field, label]) =>
          member[field] && canViewMemberContactField(member, field, viewer) ? `${label}: ${member[field]}` : null
        )
          .filter(Boolean)
          .join('\n');

        const teams = member.teamMemberRoles
          .map((role) => `${role.team.name} (${role.role}) [TeamLink](/teams/${role.team.uid})`)
          .join(', ');

        const projects = [
          ...member.createdProjects.map((p) => `${p.name} (Creator) [ProjectLink](/projects/${p.uid})`),
          ...member.projectContributions.map((c) => (c.project ? `${c.project.name} (${c.role})` : '')).filter(Boolean),
        ].join(', ');

        const asks = member.closedAsks.map((ask) => ask.title).join(', ');

        const interactions = [
          ...member.interactions
            .map((i) => (i.targetMember ? `To: ${i.targetMember.name} (${i.type})` : ''))
            .filter(Boolean),
          ...member.targetInteractions
            .map((i) => (i.sourceMember ? `From: ${i.sourceMember.name} (${i.type})` : ''))
            .filter(Boolean),
        ].join(', ');

        const experiences = member.experiences
          .map(
            (exp) =>
              `${exp.title} at ${exp.company}${exp.location ? ` in ${exp.location}` : ''} (${exp.startDate} - ${
                exp.endDate || 'Present'
              })${exp.description ? ` - ${exp.description}` : ''}`
          )
          .join('\n');

        return `Member ID: ${member.uid}
                [MemberLink](/members/${member.uid})
                Name: ${member.name}
                ${isLoggedIn ? `Bio: ${member.bio || 'Not provided'}` : ''}
                Location: ${
                  isLoggedIn && member.location
                    ? `${member.location.city || ''}${member.location.city && member.location.country ? ', ' : ''}${
                        member.location.country || ''
                      }${(member.location.city || member.location.country) && member.location.region ? ', ' : ''}${
                        member.location.region || ''
                      }`
                    : 'Not provided'
                }
                Open to Work: ${member.openToWork ? 'Yes' : 'No'}
                Skills: ${member.skills.map((s) => s.title).join(', ')}
                Teams: ${teams || 'None'}
                ${isLoggedIn ? `Social Links: ${socialLinks || 'None'}` : ''}
                ${isLoggedIn ? `Projects: ${projects || 'None'}` : ''}
                ${isLoggedIn ? `Asks: ${asks || 'None'}` : ''}
                ${isLoggedIn ? `Interactions: ${interactions || 'None'}` : ''}
                ${isLoggedIn ? `Experiences: ${experiences || 'None'}` : ''}`;
      })
      .join('\n\n');
  }
}
