import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { directoryListedMemberWhere } from '../members/member-visibility';
import { PrismaService } from '../shared/prisma.service';
import {
  accessRequestConflict,
  asEmailTemplates,
  dataRoomEmailSubject,
  normalizeEmail,
  resolveViewerAccess,
  ViewerAccess,
  visibleDocSendUrl,
} from './spv-spotlight.utils';
import { SpvSpotlightMailer } from './spv-spotlight-mailer';

const spotlightInclude = {
  media: {
    orderBy: { sortOrder: 'asc' as const },
    include: { image: { select: { url: true } } },
  },
  team: {
    select: {
      uid: true,
      name: true,
      shortDescription: true,
      longDescription: true,
      website: true,
      location: true,
      teamSize: true,
      logo: { select: { url: true } },
      fundingStage: { select: { title: true } },
      industryTags: { select: { title: true } },
      teamMemberRoles: {
        where: {
          endDate: null,
          OR: [{ teamLead: true }, { role: { contains: 'founder', mode: 'insensitive' as const } }],
          // Same public list as the team profile. Pending (L0) members stay off this card.
          member: directoryListedMemberWhere(),
        },
        select: {
          role: true,
          member: {
            select: {
              uid: true,
              name: true,
              image: { select: { url: true } },
            },
          },
        },
      },
    },
  },
};

type SpotlightWithTeam = Prisma.SpvSpotlightGetPayload<{ include: typeof spotlightInclude }>;

@Injectable()
export class SpvSpotlightsService {
  constructor(private readonly prisma: PrismaService, private readonly mailer: SpvSpotlightMailer) {}

  async getBySlug(slug: string, memberEmail: string | null) {
    const spotlight = await this.prisma.spvSpotlight.findUnique({
      where: { slug },
      include: spotlightInclude,
    });
    if (!spotlight) {
      throw new NotFoundException('SPV spotlight not found');
    }

    const email = memberEmail ? normalizeEmail(memberEmail) : null;
    const member = email
      ? await this.prisma.member.findFirst({
          where: { email: { equals: email, mode: 'insensitive' }, deletedAt: null },
          select: { uid: true },
        })
      : null;

    const [request, participant] = member
      ? await Promise.all([
          this.prisma.spvAccessRequest.findUnique({
            where: { spvSpotlightUid_memberUid: { spvSpotlightUid: spotlight.uid, memberUid: member.uid } },
            select: { status: true },
          }),
          this.prisma.spvSpotlightParticipant.findUnique({
            where: { spvSpotlightUid_memberUid: { spvSpotlightUid: spotlight.uid, memberUid: member.uid } },
            select: { type: true, cohort: true, access: true, dataRoomEmailSentAt: true },
          }),
        ])
      : [null, null];

    const viewerAccess = resolveViewerAccess({
      hasToken: !!email,
      requestStatus: request?.status ?? null,
      isPreApproved: participant?.type === 'INVESTOR' && participant.cohort === 'PRE_APPROVED',
      isFounder: participant?.type === 'FOUNDER' && participant.access !== 'RESTRICTED',
    });

    return this.toPublic(spotlight, viewerAccess, !!participant?.dataRoomEmailSentAt);
  }

  async sendDataRoomAccessEmail(slug: string, memberEmail: string | null) {
    if (!memberEmail) {
      throw new UnauthorizedException('Sign in to request the data room email');
    }
    const spotlight = await this.prisma.spvSpotlight.findUnique({
      where: { slug },
      include: { team: { select: { name: true } } },
    });
    if (!spotlight) {
      throw new NotFoundException('SPV spotlight not found');
    }
    const email = normalizeEmail(memberEmail);
    const member = await this.prisma.member.findFirst({
      where: { email: { equals: email, mode: 'insensitive' }, deletedAt: null },
      select: { uid: true, name: true, email: true },
    });
    if (!member?.email) {
      throw new UnauthorizedException('Sign in to request the data room email');
    }
    const [request, participant] = await Promise.all([
      this.prisma.spvAccessRequest.findUnique({
        where: { spvSpotlightUid_memberUid: { spvSpotlightUid: spotlight.uid, memberUid: member.uid } },
        select: { status: true },
      }),
      this.prisma.spvSpotlightParticipant.findUnique({
        where: { spvSpotlightUid_memberUid: { spvSpotlightUid: spotlight.uid, memberUid: member.uid } },
      }),
    ]);
    const viewerAccess = resolveViewerAccess({
      hasToken: true,
      requestStatus: request?.status ?? null,
      isPreApproved: participant?.type === 'INVESTOR' && participant.cohort === 'PRE_APPROVED',
      isFounder: participant?.type === 'FOUNDER' && participant.access !== 'RESTRICTED',
    });
    if (
      viewerAccess !== 'APPROVED' ||
      spotlight.status !== 'OPEN' ||
      !spotlight.emailOnDataRoomRequest ||
      !spotlight.docSendUrl ||
      !participant
    ) {
      throw new ForbiddenException('Data room email is not available');
    }
    if (participant.dataRoomEmailSentAt) {
      return { docSendUrl: spotlight.docSendUrl, alreadySent: true };
    }
    const claimed = await this.prisma.spvSpotlightParticipant.updateMany({
      where: { uid: participant.uid, dataRoomEmailSentAt: null },
      data: { dataRoomEmailSentAt: new Date() },
    });
    if (claimed.count !== 1) {
      return { docSendUrl: spotlight.docSendUrl, alreadySent: true };
    }
    const resolved = asEmailTemplates(spotlight.emailTemplates, spotlight.title).dataRoomAccess;
    const investorName = member.name?.trim() || '';
    const template = { ...resolved, subject: dataRoomEmailSubject(resolved.subject, investorName) };
    try {
      await this.mailer.send({
        spotlight: {
          uid: spotlight.uid,
          slug: spotlight.slug,
          title: spotlight.title,
          supportEmail: spotlight.supportEmail,
          senderEmail: spotlight.senderEmail,
          senderName: spotlight.senderName,
          replyToEmail: spotlight.replyToEmail,
          teamName: spotlight.team.name,
        },
        template,
        to: member.email,
        memberUid: member.uid,
        memberName: investorName,
        from: { email: template.fromEmail, name: template.fromName },
        cc: template.cc,
        replyTo: template.replyTo.trim() || template.fromEmail,
        bccSender: true,
        bcc: extraDataRoomBcc(),
        extra: { docSendLink: spotlight.docSendUrl },
      });
    } catch (error) {
      await this.prisma.spvSpotlightParticipant.update({
        where: { uid: participant.uid },
        data: { dataRoomEmailSentAt: null },
      });
      throw error;
    }
    return { docSendUrl: spotlight.docSendUrl, alreadySent: false };
  }

  async sendDataRoomAccessEmailsForLoginTokens(slug: string, loginTokens: string[]) {
    const results: { email: string | null; status: 'sent' | 'already_sent' | 'failed'; reason?: string }[] = [];
    for (const raw of loginTokens) {
      const email = emailFromLoginToken(raw);
      if (!email) {
        results.push({ email: null, status: 'failed', reason: 'Invalid login token' });
        continue;
      }
      try {
        const result = await this.sendDataRoomAccessEmail(slug, email);
        results.push({ email, status: result.alreadySent ? 'already_sent' : 'sent' });
      } catch (error) {
        const reason = error instanceof HttpException ? error.message : 'Send failed';
        results.push({ email, status: 'failed', reason });
      }
    }
    return { results };
  }

  async requestAccess(
    slug: string,
    body: { email: string; name: string; role: string; organization: string; isAccreditedInvestor: true },
    actorEmail: string | null
  ) {
    const spotlight = await this.prisma.spvSpotlight.findUnique({ where: { slug } });
    if (!spotlight) {
      throw new NotFoundException('SPV spotlight not found');
    }
    if (spotlight.status === 'CLOSED') {
      throw new HttpException({ message: 'This spotlight is closed' }, HttpStatus.CONFLICT);
    }

    const email = normalizeEmail(actorEmail || body.email);
    let member = await this.prisma.member.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      include: { investorProfile: true },
    });
    const isNewMember = !member;

    // A signed-out caller has only typed an email, which proves nothing. They can start a new
    // pending member, but they cannot file a request or change anything for an existing one.
    if (member && !actorEmail) {
      throw new UnauthorizedException('Sign in to request access');
    }

    if (!member) {
      member = await this.prisma.member.create({
        data: {
          email,
          name: body.name.trim(),
          role: body.role.trim(),
          signUpSource: `spv-${spotlight.slug}`,
          memberApproval: {
            create: { state: 'PENDING', reason: 'SPV Spotlight access request' },
          },
        },
        include: { investorProfile: true },
      });
    } else if (body.role.trim() && member.role !== body.role.trim()) {
      member = await this.prisma.member.update({
        where: { uid: member.uid },
        data: { role: body.role.trim() },
        include: { investorProfile: true },
      });
    }

    await this.ensureAccreditedProfile(
      member.uid,
      member.investorProfile?.uid ?? null,
      member.investorProfile?.secRulesAccepted ?? false
    );
    const teamUid = await this.attachOrganization(member.uid, body.role.trim(), body.organization.trim());

    const [existing, preApproved] = await Promise.all([
      this.prisma.spvAccessRequest.findUnique({
        where: { spvSpotlightUid_memberUid: { spvSpotlightUid: spotlight.uid, memberUid: member.uid } },
        select: { status: true },
      }),
      this.prisma.spvSpotlightParticipant.findFirst({
        where: { spvSpotlightUid: spotlight.uid, memberUid: member.uid, type: 'INVESTOR', cohort: 'PRE_APPROVED' },
        select: { uid: true },
      }),
    ]);

    const conflict = accessRequestConflict({
      requestStatus: existing?.status ?? null,
      isPreApproved: !!preApproved,
    });
    if (conflict) {
      throw new HttpException({ reason: conflict }, HttpStatus.CONFLICT);
    }

    await this.prisma.spvAccessRequest.create({
      data: {
        spvSpotlightUid: spotlight.uid,
        memberUid: member.uid,
        role: body.role.trim(),
        organization: body.organization.trim(),
        teamUid,
        isAccreditedInvestor: true,
        status: 'PENDING',
      },
    });

    return { memberUid: member.uid, isNewMember };
  }

  private async ensureAccreditedProfile(memberUid: string, profileUid: string | null, alreadyAccepted: boolean) {
    if (!profileUid) {
      const profile = await this.prisma.investorProfile.create({
        data: {
          memberUid,
          investmentFocus: [],
          secRulesAccepted: true,
          secRulesAcceptedAt: new Date(),
        },
      });
      await this.prisma.member.update({
        where: { uid: memberUid },
        data: { investorProfileId: profile.uid },
      });
      return;
    }
    if (!alreadyAccepted) {
      await this.prisma.investorProfile.update({
        where: { uid: profileUid },
        data: { secRulesAccepted: true, secRulesAcceptedAt: new Date() },
      });
    }
  }

  private async attachOrganization(memberUid: string, role: string, organization: string): Promise<string> {
    const name = organization.trim();
    let team = await this.prisma.team.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { uid: true },
    });
    if (!team) {
      try {
        team = await this.prisma.team.create({
          data: { name, accessLevel: 'L0' },
          select: { uid: true },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          team = await this.prisma.team.findFirst({
            where: { name: { equals: name, mode: 'insensitive' } },
            select: { uid: true },
          });
        }
        if (!team) {
          throw error;
        }
      }
    }

    if (!team) {
      throw new Error('Team was not created');
    }

    const resolvedTeam = team;
    const roles = await this.prisma.teamMemberRole.findMany({
      where: { memberUid },
      select: { teamUid: true, mainTeam: true },
    });
    const existing = roles.find((row) => row.teamUid === resolvedTeam.uid);
    if (!existing) {
      await this.prisma.teamMemberRole.create({
        data: {
          memberUid,
          teamUid: resolvedTeam.uid,
          role,
          investmentTeam: true,
          mainTeam: !roles.some((row) => row.mainTeam),
        },
      });
    }
    return resolvedTeam.uid;
  }

  private toPublic(spotlight: SpotlightWithTeam, viewerAccess: ViewerAccess, dataRoomEmailSent = false) {
    const seen = new Set<string>();
    const founders = spotlight.team.teamMemberRoles
      .filter((row) => {
        if (seen.has(row.member.uid)) {
          return false;
        }
        seen.add(row.member.uid);
        return true;
      })
      .map((row) => ({
        uid: row.member.uid,
        name: row.member.name,
        imageUrl: row.member.image?.url ?? null,
        role: row.role,
      }));

    const emailOnDataRoomRequest = Boolean(spotlight.emailOnDataRoomRequest && spotlight.docSendUrl);
    const showDataRoom = visibleDocSendUrl(spotlight.status, viewerAccess, spotlight.docSendUrl);

    return {
      uid: spotlight.uid,
      slug: spotlight.slug,
      status: spotlight.status,
      title: spotlight.title,
      description: spotlight.description,
      supportEmail: spotlight.supportEmail,
      closesAt: spotlight.closesAt,
      spvDetails: {
        fundName: spotlight.fundName ?? null,
        investment: spotlight.investment ?? null,
        targetSpvSize: spotlight.targetSpvSize ?? null,
        minimumInvestment: spotlight.minimumInvestment ?? null,
        managementFee: spotlight.managementFee ?? null,
        carriedInterest: spotlight.carriedInterest ?? null,
        expenseReserve: spotlight.expenseReserve ?? null,
        investorEligibility: spotlight.investorEligibility ?? null,
        liquidity: spotlight.liquidity ?? null,
      },
      docSendUrl: showDataRoom,
      emailOnDataRoomRequest,
      dataRoomEmailSent,
      team: {
        uid: spotlight.team.uid,
        name: spotlight.team.name,
        logoUrl: spotlight.team.logo?.url ?? null,
        shortDescription: spotlight.team.shortDescription ?? '',
        longDescription: spotlight.team.longDescription,
        summary: spotlight.summary,
        website: spotlight.team.website,
        location: spotlight.team.location,
        teamSize: spotlight.team.teamSize,
        fundingStage: spotlight.team.fundingStage?.title ?? null,
        tags: spotlight.team.industryTags.map((tag) => tag.title),
        founders,
      },
      media: spotlight.media.map((item) => ({
        url: item.image.url,
        alt: item.alt,
        fit: item.fit === 'contain' ? 'contain' : 'cover',
      })),
      viewerAccess,
    };
  }
}

const LOGIN_TOKEN_PURPOSE = 'login_token';

function emailFromLoginToken(raw: string): string | null {
  const token = loginTokenValue(raw);
  const claims = unverifiedClaims(token);
  if (!claims || claims.purpose !== LOGIN_TOKEN_PURPOSE) return null;
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email.includes('@')) return null;
  return email;
}

function loginTokenValue(raw: string): string {
  const trimmed = raw.trim();
  try {
    const fromQuery = new URL(trimmed).searchParams.get('loginToken');
    if (fromQuery) return fromQuery;
  } catch {
    // The value is a raw token, not a URL.
  }
  return trimmed;
}

function unverifiedClaims(token: string): Record<string, unknown> | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}

function extraDataRoomBcc(): string[] {
  return (process.env.SPV_DATA_ROOM_BCC ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean);
}
