import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DemoDay, DemoDayParticipantStatus, DemoDayStatus, PushNotificationCategory } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { AnalyticsService } from '../analytics/service/analytics.service';
import { MembersService } from '../members/members.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { CreateDemoDayInvestorApplicationDto } from '@protocol-labs-network/contracts';
import {
  ADMIN_PERMISSIONS,
  DEMODAY_PERMISSIONS,
  MEMBER_PERMISSIONS,
} from '../access-control-v2/access-control-v2.constants';
import {
  hasDemoDayAdminPermissionForHost,
  getDemoDayAdminPermissionForHost,
  flattenPermissionCodesFromMemberRelations,
  MemberPermissionRelations,
  canReassignDemoDayHost,
  hasHostScopedDemoDayAdminCode,
  hasDirectoryFullOrDemoDayAll,
  getPermissionCodes,
} from './utils/demo-day-admin-permissions.util';
import { MemberWithRoles } from '../utils/constants';
import { NotificationServiceClient } from '../notifications/notification-service.client';
import { MemberApprovalsService } from '../member-approvals/member-approvals.service';
import { FollowsService } from '../follows/follows.service';

export type ParticipatingTeam = {
  uid: string;
  name: string;
  shortDescription: string | null;
  logoUrl: string | null;
  isFollowing: boolean;
  newsCount: number;
};

type ExpressInterestStats = {
  saved: number;
  liked: number;
  connected: number;
  invested: number;
  referral: number;
  feedback: number;
  total: number;
};

// Statuses that trigger notifications
const NOTIFIABLE_STATUSES: DemoDayStatus[] = [
  DemoDayStatus.UPCOMING,
  DemoDayStatus.REGISTRATION_OPEN,
  DemoDayStatus.EARLY_ACCESS,
  DemoDayStatus.ACTIVE,
];

export type ChannelType =
  | 'SUPPORT'
  | 'DEMO_DAY_SUBSCRIPTION'
  | 'DEMO_DAY_APPLICATION'
  | 'DEMO_DAY_APPLICATION_FOUNDERS_FORGE'
  | 'DEMO_DAY_APPLICATION_CRECIMIENTO'
  | 'DEMO_DAY_APPLICATION_FOUNDER_SCHOOL'
  | 'DEMO_DAY_APPLICATION_CRECIMIENTO_FOUNDER_SCHOOL'
  | 'DEMO_DAY_APPLICATION_PROTOCOL_LABS'
  | 'SIGN_UP_AND_VERIFIED'
  | 'JOB_ASPIRANT_SIGN_UP'
  | 'DEFAULT';

function formatDateMMDDYYYY(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const yyyy = String(d.getFullYear());
  return `${mm}.${dd}.${yyyy}`;
}

function resolveChannelTypeAndApplicationDate(args: { host?: string | null; applicationStartDate: Date }): {
  channelType: ChannelType;
  applicationDate: string;
} {
  const host = (args.host ?? '').trim().toLowerCase();

  let channelType: ChannelType = 'DEMO_DAY_APPLICATION';

  if (host === 'founders forge') channelType = 'DEMO_DAY_APPLICATION_FOUNDERS_FORGE';
  else if (host === 'crecimiento') channelType = 'DEMO_DAY_APPLICATION_CRECIMIENTO';
  else if (host === 'founder school') channelType = 'DEMO_DAY_APPLICATION_FOUNDER_SCHOOL';
  else if (host === 'crecimiento + founder school') channelType = 'DEMO_DAY_APPLICATION_CRECIMIENTO_FOUNDER_SCHOOL';
  else if (host === 'protocol labs') channelType = 'DEMO_DAY_APPLICATION_PROTOCOL_LABS';

  return {
    channelType,
    applicationDate: formatDateMMDDYYYY(args.applicationStartDate),
  };
}

@Injectable()
export class DemoDaysService {
  private readonly logger = new Logger(DemoDaysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly analyticsService: AnalyticsService,
    private readonly membersService: MembersService,
    private readonly pushNotificationsService: PushNotificationsService,
    private readonly notificationServiceClient: NotificationServiceClient,
    private readonly memberApprovalsService: MemberApprovalsService,
    private readonly followsService: FollowsService
  ) {}

  /** Resolve member with effectivePermissionCodes from admin JWT (email or memberUid on token). */
  private async findEnrichedAdminActor(
    actorEmail: string | undefined,
    adminJwt?: { memberUid?: string; uid?: string }
  ): Promise<MemberWithRoles | null> {
    if (actorEmail) {
      const m = await this.membersService.findMemberByEmail(actorEmail);
      return m ? (m as MemberWithRoles) : null;
    }
    const uid = adminJwt?.memberUid ?? adminJwt?.uid;
    if (!uid || typeof uid !== 'string') return null;
    const row = await this.prisma.member.findUnique({ where: { uid }, select: { email: true } });
    if (!row?.email) return null;
    const m = await this.membersService.findMemberByEmail(row.email);
    return m ? (m as MemberWithRoles) : null;
  }

  /** Host-scoped demo-day admin JWT must match this demo day's host (stats/report-only bypass). */
  async getDemoDayBySlugURLForAdminRead(
    slugURL: string,
    jwtCodes: string[],
    actorEmail?: string,
    adminJwt?: { memberUid?: string; uid?: string }
  ) {
    const demoDayRow = await this.getDemoDayBySlugURL(slugURL);
    const codes = jwtCodes ?? [];
    if (hasDirectoryFullOrDemoDayAll(codes)) {
      return demoDayRow;
    }
    if (!hasHostScopedDemoDayAdminCode(codes)) {
      return demoDayRow;
    }
    const actor = await this.findEnrichedAdminActor(actorEmail, adminJwt);
    if (!actor || !hasDemoDayAdminPermissionForHost(actor, demoDayRow.host)) {
      throw new ForbiddenException('No demo day admin access');
    }
    return demoDayRow;
  }

  async assertActorCanReadDemoDayOrThrow(
    jwtCodes: string[] | undefined,
    actorEmail: string | undefined,
    adminJwt: { memberUid?: string; uid?: string } | undefined,
    demoDayUidOrSlug: string
  ): Promise<void> {
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);
    const codes = jwtCodes ?? [];
    if (hasDirectoryFullOrDemoDayAll(codes)) {
      return;
    }
    if (
      !hasHostScopedDemoDayAdminCode(codes) &&
      (codes.includes(DEMODAY_PERMISSIONS.STATS_READ) || codes.includes(DEMODAY_PERMISSIONS.REPORT_LINK_READ))
    ) {
      return;
    }
    const actor = await this.findEnrichedAdminActor(actorEmail, adminJwt);
    if (!actor || !hasDemoDayAdminPermissionForHost(actor, demoDay.host)) {
      throw new ForbiddenException('No demo day admin access');
    }
  }

  async assertActorCanManageDemoDayOrThrow(
    actorEmail: string | undefined,
    adminJwt: { memberUid?: string; uid?: string } | undefined,
    demoDayUidOrSlug: string
  ): Promise<void> {
    const actor = await this.findEnrichedAdminActor(actorEmail, adminJwt);
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);
    if (!actor || !hasDemoDayAdminPermissionForHost(actor, demoDay.host)) {
      throw new ForbiddenException('No demo day admin access');
    }
  }

  async assertActorCanManageDemoDayHostOrThrow(
    actorEmail: string | undefined,
    adminJwt: { memberUid?: string; uid?: string } | undefined,
    host: string
  ): Promise<void> {
    const actor = await this.findEnrichedAdminActor(actorEmail, adminJwt);
    if (!actor || !hasDemoDayAdminPermissionForHost(actor, host)) {
      throw new ForbiddenException('No demo day admin access');
    }
  }

  async getDemoDayReportLink(): Promise<{ url: string }> {
    const url = process.env.DEMO_DAY_REPORT_LINK;

    if (!url) {
      throw new NotFoundException('DEMO_DAY_REPORT_LINK is not configured');
    }

    return { url };
  }

  // Public methods

  async getDemoDayAccess(
    memberEmail: string | null,
    demoDayUidOrSlug: string
  ): Promise<{
    access: 'none' | 'INVESTOR' | 'FOUNDER' | 'SUPPORT';
    status: 'NONE' | 'UPCOMING' | 'REGISTRATION_OPEN' | 'ACTIVE' | 'COMPLETED';
    uid?: string;
    slugURL?: string;
    host?: string | null;
    date?: string;
    title?: string;
    description?: string;
    shortDescription?: string | null;
    approximateStartDate?: string | null;
    supportEmail?: string | null;
    teamsCount?: number;
    investorsCount?: number;
    teams: ParticipatingTeam[];
    isDemoDayAdmin?: boolean;
    isDemoDayReadOnlyAdmin?: boolean;
    isEarlyAccess?: boolean;
    isPending?: boolean;
    confidentialityAccepted?: boolean;
    logoUrl?: string | null;
    primaryColor?: string | null;
    landingLogosEnabled?: boolean;
    headerImageUrl?: string | null;
    programFieldEnabled?: boolean | null;
    programFieldOptions?: string[] | null;
    stageTagEnabled?: boolean | null;
  }> {
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);
    if (!demoDay) {
      return {
        access: 'none',
        status: 'NONE',
        teamsCount: 0,
        investorsCount: 0,
        teams: [],
        confidentialityAccepted: false,
        isPending: false,
      };
    }

    const isCompleted = demoDay.status === DemoDayStatus.COMPLETED;
    const [investorsCount, teamsCount, teams] = await Promise.all([
      this.getQualifiedInvestorsCount(),
      isCompleted ? Promise.resolve(0) : this.getTeamsCountForDemoDay(demoDay.uid),
      isCompleted
        ? this.getParticipatingTeamsForCompletedDemoDay(demoDay.uid, memberEmail)
        : Promise.resolve([] as ParticipatingTeam[]),
    ]);

    const resolvedTeamsCount = isCompleted ? teams.length : teamsCount;

    // Handle unauthorized users
    if (!memberEmail) {
      return {
        access: 'none',
        uid: demoDay.uid,
        slugURL: demoDay.slugURL,
        status: this.getExternalDemoDayStatus(demoDay.status),
        host: demoDay.host,
        date: demoDay.startDate.toISOString(),
        title: demoDay.title,
        description: demoDay.description,
        shortDescription: demoDay.shortDescription,
        approximateStartDate: demoDay.approximateStartDate,
        supportEmail: demoDay.supportEmail,
        teamsCount: resolvedTeamsCount,
        investorsCount: investorsCount,
        teams,
        confidentialityAccepted: false,
        isPending: false,
        logoUrl: demoDay.logoUrl ?? null,
        primaryColor: demoDay.primaryColor ?? '#1a45e6',
        landingLogosEnabled: demoDay.landingLogosEnabled ?? true,
        headerImageUrl: demoDay.headerImageUrl ?? null,
        programFieldEnabled: demoDay.programFieldEnabled ?? null,
        programFieldOptions: demoDay.programFieldOptions ?? null,
        stageTagEnabled: demoDay.stageTagEnabled ?? null,
      };
    }

    const member = await this.getMemberWithDemoDayParticipants(memberEmail, demoDay.uid);

    if (!member || member.memberApproval?.state === 'REJECTED') {
      return {
        access: 'none',
        uid: demoDay.uid,
        slugURL: demoDay.slugURL,
        status: this.getExternalDemoDayStatus(demoDay.status),
        host: demoDay.host,
        teamsCount: resolvedTeamsCount,
        investorsCount,
        teams,
        isPending: false,
        logoUrl: demoDay.logoUrl ?? null,
        primaryColor: demoDay.primaryColor ?? '#1a45e6',
        landingLogosEnabled: demoDay.landingLogosEnabled ?? true,
        headerImageUrl: demoDay.headerImageUrl ?? null,
        programFieldEnabled: demoDay.programFieldEnabled ?? null,
        programFieldOptions: demoDay.programFieldOptions ?? null,
        stageTagEnabled: demoDay.stageTagEnabled ?? null,
      };
    }

    let participant = member.demoDayParticipants[0];

    const rbacCodes = flattenPermissionCodesFromMemberRelations(member);
    const rbacMemberStub = { effectivePermissionCodes: rbacCodes } as MemberWithRoles;
    const hasMemberLevelAdminAccess = hasDemoDayAdminPermissionForHost(rbacMemberStub, demoDay.host);

    if (participant?.status === DemoDayParticipantStatus.INVITED) {
      await this.prisma.demoDayParticipant.update({
        where: { uid: participant.uid },
        data: { status: 'ENABLED' },
      });
      participant = { ...participant, status: 'ENABLED' as const };
    }

    if (!participant || participant.status !== DemoDayParticipantStatus.ENABLED) {
      if (hasMemberLevelAdminAccess) {
        const p = participant;
        return {
          access: 'SUPPORT',
          uid: demoDay.uid,
          slugURL: demoDay.slugURL,
          host: demoDay.host,
          date: demoDay.startDate.toISOString(),
          title: demoDay.title,
          description: demoDay.description,
          shortDescription: demoDay.shortDescription,
          approximateStartDate: demoDay.approximateStartDate,
          supportEmail: demoDay.supportEmail,
          status: this.getExternalDemoDayStatus(demoDay.status),
          isEarlyAccess: demoDay.status === DemoDayStatus.EARLY_ACCESS,
          isDemoDayAdmin: true,
          isDemoDayReadOnlyAdmin: false,
          confidentialityAccepted: p?.confidentialityAccepted ?? false,
          isPending: p?.status === DemoDayParticipantStatus.PENDING,
          teamsCount: resolvedTeamsCount,
          investorsCount,
          teams,
          logoUrl: demoDay.logoUrl ?? null,
          primaryColor: demoDay.primaryColor ?? '#1a45e6',
          landingLogosEnabled: demoDay.landingLogosEnabled ?? true,
          headerImageUrl: demoDay.headerImageUrl ?? null,
          programFieldEnabled: demoDay.programFieldEnabled ?? null,
          programFieldOptions: demoDay.programFieldOptions ?? null,
          stageTagEnabled: demoDay.stageTagEnabled ?? null,
        };
      }

      return {
        access: 'none',
        uid: demoDay.uid,
        slugURL: demoDay.slugURL,
        status: this.getExternalDemoDayStatus(demoDay.status),
        host: demoDay.host,
        date: demoDay.startDate.toISOString(),
        title: demoDay.title,
        description: demoDay.description,
        shortDescription: demoDay.shortDescription,
        approximateStartDate: demoDay.approximateStartDate,
        supportEmail: demoDay.supportEmail,
        teamsCount: resolvedTeamsCount,
        investorsCount,
        teams,
        confidentialityAccepted: participant?.confidentialityAccepted ?? false,
        isPending: participant?.status === DemoDayParticipantStatus.PENDING,
        logoUrl: demoDay.logoUrl ?? null,
        primaryColor: demoDay.primaryColor ?? '#1a45e6',
        landingLogosEnabled: demoDay.landingLogosEnabled ?? true,
        headerImageUrl: demoDay.headerImageUrl ?? null,
        programFieldEnabled: demoDay.programFieldEnabled ?? null,
        programFieldOptions: demoDay.programFieldOptions ?? null,
        stageTagEnabled: demoDay.stageTagEnabled ?? null,
      };
    }

    const access = participant.type;

    return {
      access,
      uid: demoDay.uid,
      slugURL: demoDay.slugURL,
      host: demoDay.host,
      date: demoDay.startDate.toISOString(),
      title: demoDay.title,
      description: demoDay.description,
      shortDescription: demoDay.shortDescription,
      approximateStartDate: demoDay.approximateStartDate,
      supportEmail: demoDay.supportEmail,
      status: this.getExternalDemoDayStatus(
        demoDay.status,
        participant.type === 'FOUNDER' || participant.hasEarlyAccess
      ),
      isEarlyAccess: demoDay.status === DemoDayStatus.EARLY_ACCESS,
      isDemoDayAdmin: participant.isDemoDayAdmin || hasMemberLevelAdminAccess,
      isDemoDayReadOnlyAdmin: participant.isDemoDayReadOnlyAdmin || false,
      confidentialityAccepted: participant.confidentialityAccepted,
      teamsCount: resolvedTeamsCount,
      investorsCount,
      teams,
      isPending: false,
      logoUrl: demoDay.logoUrl ?? null,
      primaryColor: demoDay.primaryColor ?? '#1a45e6',
      landingLogosEnabled: demoDay.landingLogosEnabled ?? true,
      headerImageUrl: demoDay.headerImageUrl ?? null,
      programFieldEnabled: demoDay.programFieldEnabled ?? null,
      programFieldOptions: demoDay.programFieldOptions ?? null,
      stageTagEnabled: demoDay.stageTagEnabled ?? null,
    };
  }

  // Admin methods

  async createDemoDay(
    data: {
      startDate: Date;
      endDate: Date;
      title: string;
      slugURL: string;
      description: string;
      shortDescription?: string | null;
      approximateStartDate?: string | null;
      supportEmail?: string | null;
      host: string;
      status: DemoDayStatus;
    },
    actorEmail?: string,
    adminJwt?: { memberUid?: string; uid?: string }
  ): Promise<DemoDay> {
    await this.assertActorCanManageDemoDayHostOrThrow(actorEmail, adminJwt, data.host);

    const actor = await this.findEnrichedAdminActor(actorEmail, adminJwt);
    const actorUid = actor && 'uid' in actor ? (actor as { uid?: string }).uid : undefined;

    // Check if slug already exists
    const slugURL = data.slugURL;
    const existingDemoDay = await this.prisma.demoDay.findFirst({ where: { slugURL, isDeleted: false } });
    if (existingDemoDay) {
      throw new ConflictException(
        `A demo day with slug "${slugURL}" already exists. Please choose a different title or slug.`
      );
    }

    const created = await this.prisma.demoDay.create({
      data: {
        startDate: data.startDate,
        endDate: data.endDate,
        title: data.title,
        description: data.description,
        shortDescription: data.shortDescription,
        approximateStartDate: data.approximateStartDate,
        supportEmail: data.supportEmail,
        host: data.host,
        status: data.status,
        slugURL,
      },
    });

    // Create associated branding record
    await this.prisma.demoDayBranding.create({
      data: { demoDayUid: created.uid },
    });

    // Track "Demo Day created"
    await this.analyticsService.trackEvent({
      name: 'demo-day-created',
      distinctId: created.uid,
      properties: {
        demoDayUid: created.uid,
        title: created.title,
        description: created.description,
        shortDescription: created.shortDescription,
        startDate: created.startDate?.toISOString?.() || null,
        endDate: created.endDate?.toISOString?.() || null,
        host: created.host || null,
        status: created.status,
        actorUid: actorUid || null,
        actorEmail: actorEmail || null,
      },
    });

    return created;
  }

  async getAllDemoDays(): Promise<DemoDay[]> {
    return this.prisma.demoDay.findMany({
      where: { isDeleted: false },
      select: {
        id: true,
        uid: true,
        slugURL: true,
        startDate: true,
        endDate: true,
        approximateStartDate: true,
        title: true,
        description: true,
        shortDescription: true,
        supportEmail: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        isDeleted: true,
        deletedAt: true,
        host: true,
        notificationsEnabled: true,
        notifyBeforeStartHours: true,
        notifyBeforeEndHours: true,
        dashboardEnabled: true,
        programFieldEnabled: true,
        programFieldOptions: true,
        stageTagEnabled: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Get all demo days for admin back-office.
   * - directory.admin.full / demoday.admin.all: all demo days
   * - demoday.stats.read / demoday.report_link.read alone (no host-scoped demoday.admin.*): all demo days (global browse)
   * - Otherwise host-scoped demoday.admin.<host>: only demo days whose host maps to an assigned permission code
   * JWT union DB permissions when memberUid is present.
   */
  async getAllDemoDaysForAdmin(userRoles: string[], memberUid?: string): Promise<DemoDay[]> {
    const permissionCodes = new Set<string>(userRoles ?? []);

    if (memberUid) {
      const member = await this.prisma.member.findUnique({
        where: { uid: memberUid },
        select: {
          memberPermissionsV2: { select: { permission: { select: { code: true } } } },
          policyAssignmentsV2: {
            select: {
              policy: { select: { policyPermissions: { select: { permission: { select: { code: true } } } } } },
            },
          },
        },
      });

      if (member) {
        for (const code of flattenPermissionCodesFromMemberRelations(member)) {
          permissionCodes.add(code);
        }
      }
    }

    const codesArr = [...permissionCodes];

    if (permissionCodes.has(ADMIN_PERMISSIONS.DIRECTORY_FULL) || permissionCodes.has(DEMODAY_PERMISSIONS.ADMIN_ALL)) {
      return this.getAllDemoDays();
    }

    if (
      !hasHostScopedDemoDayAdminCode(codesArr) &&
      (permissionCodes.has(DEMODAY_PERMISSIONS.STATS_READ) || permissionCodes.has(DEMODAY_PERMISSIONS.REPORT_LINK_READ))
    ) {
      return this.getAllDemoDays();
    }

    const allDemoDays = await this.getAllDemoDays();
    return allDemoDays.filter((demoDay) => {
      const permission = getDemoDayAdminPermissionForHost(demoDay.host);
      return !!permission && permissionCodes.has(permission);
    });
  }

  async getAllDemoDaysPublic(memberEmail?: string | null) {
    // Get all demo days and member info in parallel
    const [demoDays, member, investorsCount] = await Promise.all([
      this.prisma.demoDay.findMany({
        where: { isDeleted: false, status: { not: DemoDayStatus.ARCHIVED } },
        orderBy: { createdAt: 'desc' },
        include: { branding: { include: { logo: true, headerImage: true } } },
      }),
      memberEmail ? this.getMemberWithDemoDayParticipants(memberEmail) : Promise.resolve(null),
      this.getQualifiedInvestorsCount(),
    ]);

    // For each demo day, get counts and determine access
    return await Promise.all(
      demoDays
        .sort((a, b) => {
          // Define sort order: ACTIVE(0), EARLY_ACCESS(1), REGISTRATION_OPENED(2), UPCOMING(3), COMPLETED(4)
          const statusOrder = {
            [DemoDayStatus.ACTIVE]: 0,
            [DemoDayStatus.EARLY_ACCESS]: 1,
            [DemoDayStatus.REGISTRATION_OPEN]: 2,
            [DemoDayStatus.UPCOMING]: 3,
            [DemoDayStatus.COMPLETED]: 4,
          };

          const aOrder = statusOrder[a.status] !== undefined ? statusOrder[a.status] : 999;
          const bOrder = statusOrder[b.status] !== undefined ? statusOrder[b.status] : 999;

          if (aOrder !== bOrder) {
            return aOrder - bOrder;
          }

          // Same status: sort by startDate ascending
          const aDate = a.startDate instanceof Date ? a.startDate.getTime() : new Date(a.startDate).getTime();
          const bDate = b.startDate instanceof Date ? b.startDate.getTime() : new Date(b.startDate).getTime();
          return bDate - aDate;
        })
        .map(async (demoDay) => {
          const teamsCount = await this.getTeamsCountForDemoDay(demoDay.uid);

          // Check member-level admin access for this specific demo day (host-scoped)
          const hasMemberLevelAdminAccess = member ? this.hasDemoDayAdminAccess(member, demoDay.host) : false;

          // Determine access for this demo day
          let access: 'none' | 'INVESTOR' | 'FOUNDER' | 'SUPPORT' = 'none';
          let isDemoDayAdmin = false;
          let isDemoDayReadOnlyAdmin = false;
          let isEarlyAccess = false;
          let isPending = false;
          let confidentialityAccepted = false;

          if (member && member.memberApproval?.state === 'APPROVED') {
            const participant = member.demoDayParticipants.find(
              (p: { demoDayUid: string }) => p.demoDayUid === demoDay.uid
            );

            if (participant && participant.status === 'ENABLED') {
              access = participant.type;
              isDemoDayAdmin = participant.isDemoDayAdmin || hasMemberLevelAdminAccess;
              isDemoDayReadOnlyAdmin = participant.isDemoDayReadOnlyAdmin || false;
              isEarlyAccess = demoDay.status === DemoDayStatus.EARLY_ACCESS;
              confidentialityAccepted = participant.confidentialityAccepted;
            }

            isPending = participant?.status === DemoDayParticipantStatus.PENDING;
          }

          // Return different data based on access level (similar to getDemoDayAccess)
          const baseResponse = {
            slugURL: demoDay.slugURL,
            date: demoDay.startDate.toISOString(),
            title: demoDay.title,
            description: demoDay.description,
            shortDescription: demoDay.shortDescription,
            approximateStartDate: demoDay.approximateStartDate,
            supportEmail: demoDay.supportEmail,
            access,
            host: demoDay.host,
            status: this.getExternalDemoDayStatus(
              demoDay.status,
              access === 'FOUNDER' ||
                (member?.demoDayParticipants.find((p: { demoDayUid: string }) => p.demoDayUid === demoDay.uid)
                  ?.hasEarlyAccess ??
                  false)
            ),
            teamsCount: access !== 'none' ? teamsCount : 0,
            investorsCount: access !== 'none' ? investorsCount : 0,
            confidentialityAccepted,
            logoUrl: demoDay.branding?.logo?.url ?? null,
            primaryColor: demoDay.branding?.primaryColor ?? '#1a45e6',
            landingLogosEnabled: demoDay.branding?.landingLogosEnabled ?? true,
            headerImageUrl: demoDay.branding?.headerImage?.url ?? null,
            programFieldEnabled: demoDay.programFieldEnabled ?? null,
            programFieldOptions: demoDay.programFieldOptions ?? null,
            stageTagEnabled: demoDay.stageTagEnabled ?? null,
          };

          // Only include these fields for authorized users
          if (access !== 'none') {
            return {
              ...baseResponse,
              uid: demoDay.uid,
              isDemoDayAdmin,
              isDemoDayReadOnlyAdmin,
              isEarlyAccess,
              isPending,
            };
          }

          return baseResponse;
        })
    );
  }

  async getDemoDayByUidOrSlug(uidOrSlug: string): Promise<
    DemoDay & {
      logoUid?: string | null;
      logoUrl?: string | null;
      primaryColor?: string | null;
      landingLogosEnabled?: boolean;
      headerImageUid?: string | null;
      headerImageUrl?: string | null;
    }
  > {
    const demoDay = await this.prisma.demoDay.findFirst({
      where: {
        OR: [
          { uid: { equals: uidOrSlug, mode: 'insensitive' } },
          { slugURL: { equals: uidOrSlug, mode: 'insensitive' } },
        ],
        isDeleted: false,
      },
      select: {
        id: true,
        uid: true,
        slugURL: true,
        startDate: true,
        endDate: true,
        approximateStartDate: true,
        title: true,
        description: true,
        shortDescription: true,
        supportEmail: true,
        status: true,
        host: true,
        notificationsEnabled: true,
        notifyBeforeStartHours: true,
        notifyBeforeEndHours: true,
        dashboardEnabled: true,
        programFieldEnabled: true,
        programFieldOptions: true,
        stageTagEnabled: true,
        createdAt: true,
        updatedAt: true,
        isDeleted: true,
        deletedAt: true,
        branding: {
          include: { logo: true, headerImage: true },
        },
      },
    });

    if (!demoDay) {
      throw new NotFoundException(`Demo day with uid or slug ${uidOrSlug} not found`);
    }

    const { branding, ...rest } = demoDay;
    return {
      ...rest,
      logoUid: branding?.logoUid ?? null,
      logoUrl: branding?.logo?.url ?? null,
      primaryColor: branding?.primaryColor ?? '#1a45e6',
      landingLogosEnabled: branding?.landingLogosEnabled ?? true,
      headerImageUid: branding?.headerImageUid ?? null,
      headerImageUrl: branding?.headerImage?.url ?? null,
    };
  }

  async getDemoDayBySlugURL(slugURL: string): Promise<
    DemoDay & {
      logoUid?: string | null;
      logoUrl?: string | null;
      primaryColor?: string | null;
      landingLogosEnabled?: boolean;
      headerImageUid?: string | null;
      headerImageUrl?: string | null;
    }
  > {
    const demoDay = await this.prisma.demoDay.findFirst({
      where: { slugURL: { equals: slugURL, mode: 'insensitive' }, isDeleted: false },
      select: {
        id: true,
        uid: true,
        slugURL: true,
        startDate: true,
        endDate: true,
        approximateStartDate: true,
        title: true,
        description: true,
        shortDescription: true,
        supportEmail: true,
        status: true,
        host: true,
        notificationsEnabled: true,
        notifyBeforeStartHours: true,
        notifyBeforeEndHours: true,
        dashboardEnabled: true,
        programFieldEnabled: true,
        programFieldOptions: true,
        stageTagEnabled: true,
        createdAt: true,
        updatedAt: true,
        isDeleted: true,
        deletedAt: true,
        branding: {
          include: { logo: true, headerImage: true },
        },
      },
    });

    if (!demoDay) {
      throw new NotFoundException(`Demo day with slug ${slugURL} not found`);
    }

    const { branding, ...rest } = demoDay;
    return {
      ...rest,
      logoUid: branding?.logoUid ?? null,
      logoUrl: branding?.logo?.url ?? null,
      primaryColor: branding?.primaryColor ?? '#1a45e6',
      landingLogosEnabled: branding?.landingLogosEnabled ?? true,
      headerImageUid: branding?.headerImageUid ?? null,
      headerImageUrl: branding?.headerImage?.url ?? null,
    };
  }

  async updateDemoDay(
    uid: string,
    data: {
      startDate?: Date;
      endDate?: Date;
      title?: string;
      slugURL?: string;
      description?: string;
      shortDescription?: string | null;
      approximateStartDate?: string | null;
      supportEmail?: string | null;
      status?: DemoDayStatus;
      host?: string | null;
      notificationsEnabled?: boolean;
      notifyBeforeStartHours?: number | null;
      notifyBeforeEndHours?: number | null;
      dashboardEnabled?: boolean;
      logoUid?: string | null;
      // NEW FIELDS
      programFieldEnabled?: boolean;
      programFieldOptions?: string[];
      stageTagEnabled?: boolean;
      primaryColor?: string | null;
      landingLogosEnabled?: boolean;
      headerImageUid?: string | null;
    },
    actorEmail?: string,
    adminJwt?: { memberUid?: string; uid?: string }
  ): Promise<
    DemoDay & {
      logoUid?: string | null;
      logoUrl?: string | null;
      primaryColor?: string | null;
      landingLogosEnabled?: boolean;
      headerImageUid?: string | null;
      headerImageUrl?: string | null;
    }
  > {
    // First check if demo day exists
    const before = await this.getDemoDayByUidOrSlug(uid);

    await this.assertActorCanManageDemoDayOrThrow(actorEmail, adminJwt, uid);

    if (data.host !== undefined && data.host !== before.host) {
      const actorResolved = await this.findEnrichedAdminActor(actorEmail, adminJwt);
      if (!actorResolved || !canReassignDemoDayHost(getPermissionCodes(actorResolved))) {
        throw new ForbiddenException('Cannot change demo day host');
      }
    }

    const actorResolvedForUid = await this.findEnrichedAdminActor(actorEmail, adminJwt);
    const actorUid =
      actorResolvedForUid && 'uid' in actorResolvedForUid ? (actorResolvedForUid as { uid?: string }).uid : undefined;

    // Check if slugURL is being updated and if it conflicts with existing demo day
    if (data.slugURL !== undefined && data.slugURL !== before.slugURL) {
      const existingDemoDay = await this.prisma.demoDay.findFirst({
        where: { slugURL: data.slugURL, isDeleted: false, uid: { not: uid } },
      });
      if (existingDemoDay) {
        throw new ConflictException(
          `A demo day with slug "${data.slugURL}" already exists. Please choose a different slug.`
        );
      }
    }

    const updateData: any = {};

    if (data.startDate !== undefined) {
      updateData.startDate = data.startDate;
    }
    if (data.endDate !== undefined) {
      updateData.endDate = data.endDate;
    }
    if (data.title !== undefined) {
      updateData.title = data.title;
    }
    if (data.slugURL !== undefined) {
      updateData.slugURL = data.slugURL;
    }
    if (data.description !== undefined) {
      updateData.description = data.description;
    }
    if (data.shortDescription !== undefined) {
      updateData.shortDescription = data.shortDescription;
    }
    if (data.approximateStartDate !== undefined) {
      updateData.approximateStartDate = data.approximateStartDate;
    }
    if (data.supportEmail !== undefined) {
      updateData.supportEmail = data.supportEmail;
    }
    if (data.status !== undefined) {
      updateData.status = data.status;
    }
    if (data.host !== undefined) {
      updateData.host = data.host;
    }
    if (data.notificationsEnabled !== undefined) {
      updateData.notificationsEnabled = data.notificationsEnabled;
    }
    if (data.notifyBeforeStartHours !== undefined) {
      updateData.notifyBeforeStartHours = data.notifyBeforeStartHours;
    }
    if (data.notifyBeforeEndHours !== undefined) {
      updateData.notifyBeforeEndHours = data.notifyBeforeEndHours;
    }
    if (data.dashboardEnabled !== undefined) {
      updateData.dashboardEnabled = data.dashboardEnabled;
    }
    if (data.programFieldEnabled !== undefined) {
      updateData.programFieldEnabled = data.programFieldEnabled;
    }
    if (data.programFieldOptions !== undefined) {
      updateData.programFieldOptions = data.programFieldOptions;
    }
    if (data.stageTagEnabled !== undefined) {
      updateData.stageTagEnabled = data.stageTagEnabled;
    }

    const updated = await this.prisma.demoDay.update({
      where: { uid },
      data: updateData,
      select: {
        id: true,
        uid: true,
        slugURL: true,
        startDate: true,
        endDate: true,
        approximateStartDate: true,
        title: true,
        description: true,
        shortDescription: true,
        supportEmail: true,
        status: true,
        host: true,
        notificationsEnabled: true,
        notifyBeforeStartHours: true,
        notifyBeforeEndHours: true,
        dashboardEnabled: true,
        programFieldEnabled: true,
        programFieldOptions: true,
        stageTagEnabled: true,
        createdAt: true,
        updatedAt: true,
        isDeleted: true,
        deletedAt: true,
      },
    });

    // Handle branding updates (logo, primaryColor, landingLogosEnabled, headerImage)
    const hasBrandingUpdate =
      data.logoUid !== undefined ||
      data.primaryColor !== undefined ||
      data.landingLogosEnabled !== undefined ||
      data.headerImageUid !== undefined;
    if (hasBrandingUpdate) {
      const updateData: Record<string, unknown> = {};
      if (data.logoUid !== undefined) updateData.logoUid = data.logoUid;
      if (data.primaryColor !== undefined) updateData.primaryColor = data.primaryColor;
      if (data.landingLogosEnabled !== undefined) updateData.landingLogosEnabled = data.landingLogosEnabled;
      if (data.headerImageUid !== undefined) updateData.headerImageUid = data.headerImageUid;
      await this.prisma.demoDayBranding.upsert({
        where: { demoDayUid: uid },
        update: updateData,
        create: {
          demoDayUid: uid,
          logoUid: data.logoUid ?? null,
          primaryColor: data.primaryColor ?? '#1a45e6',
          landingLogosEnabled: data.landingLogosEnabled ?? true,
          headerImageUid: data.headerImageUid ?? null,
        },
      });
    }

    // Fetch branding for response
    const branding = await this.prisma.demoDayBranding.findUnique({
      where: { demoDayUid: uid },
      include: { logo: true, headerImage: true },
    });

    const result: DemoDay & {
      logoUid?: string | null;
      logoUrl?: string | null;
      primaryColor?: string | null;
      landingLogosEnabled?: boolean;
      headerImageUid?: string | null;
      headerImageUrl?: string | null;
    } = {
      ...updated,
      logoUid: branding?.logoUid ?? null,
      logoUrl: branding?.logo?.url ?? null,
      primaryColor: branding?.primaryColor ?? '#1a45e6',
      landingLogosEnabled: branding?.landingLogosEnabled ?? true,
      headerImageUid: branding?.headerImageUid ?? null,
      headerImageUrl: branding?.headerImage?.url ?? null,
    };

    // Track "details updated" (name/description/startDate/endDate/slugURL) only if any changed
    const detailsChanged: string[] = [];
    if (updateData.title !== undefined && before.title !== updated.title) detailsChanged.push('title');
    if (updateData.slugURL !== undefined && before.slugURL !== updated.slugURL) detailsChanged.push('slugURL');
    if (updateData.description !== undefined && before.description !== updated.description)
      detailsChanged.push('description');
    if (updateData.startDate !== undefined && before.startDate?.toISOString?.() !== updated.startDate?.toISOString?.())
      detailsChanged.push('startDate');
    if (updateData.endDate !== undefined && before.endDate?.toISOString?.() !== updated.endDate?.toISOString?.())
      detailsChanged.push('endDate');

    if (detailsChanged.length > 0) {
      await this.analyticsService.trackEvent({
        name: 'demo-day-details-updated',
        distinctId: updated.uid,
        properties: {
          demoDayUid: updated.uid,
          changedFields: detailsChanged,
          title: updated.title,
          description: updated.description,
          startDate: updated.startDate?.toISOString?.() || null,
          actorUid: actorUid || null,
          actorEmail: actorEmail || null,
        },
      });
    }

    // Track "status updated" if changed
    const isStatusChanged = updateData.status !== undefined && before.status !== updated.status;
    if (isStatusChanged) {
      await this.analyticsService.trackEvent({
        name: 'demo-day-status-updated',
        distinctId: updated.uid,
        properties: {
          demoDayUid: updated.uid,
          fromStatus: before.status,
          toStatus: updated.status,
          actorUid: actorUid || null,
          actorEmail: actorEmail || null,
        },
      });

      // Send Demo Day announcement notification if enabled
      await this.sendDemoDayStatusNotification(updated);
    }

    const isEnablingNotifications = !before.notificationsEnabled && updated.notificationsEnabled;
    if (isEnablingNotifications && !isStatusChanged) {
      await this.sendDemoDayStatusNotification(updated);
    }

    return result;
  }

  private getExternalDemoDayStatus(
    demoDayStatus: DemoDayStatus,
    hasEarlyAccess = false
  ): 'UPCOMING' | 'REGISTRATION_OPEN' | 'ACTIVE' | 'COMPLETED' {
    if (demoDayStatus === DemoDayStatus.REGISTRATION_OPEN) {
      return 'REGISTRATION_OPEN';
    }

    // Never return EARLY_ACCESS to frontend - if hasEarlyAccess is true, return ACTIVE, otherwise return UPCOMING
    if (demoDayStatus === DemoDayStatus.EARLY_ACCESS) {
      if (hasEarlyAccess) {
        return 'ACTIVE';
      } else {
        return 'REGISTRATION_OPEN';
      }
    }

    return demoDayStatus.toUpperCase() as 'UPCOMING' | 'ACTIVE' | 'COMPLETED';
  }

  async getCurrentExpressInterestStats(
    isPrepDemoDay: boolean,
    demoDayUidOrSlug: string
  ): Promise<ExpressInterestStats> {
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);

    const agg = await this.prisma.demoDayExpressInterestStatistic.aggregate({
      where: {
        demoDayUid: demoDay.uid,
        isPrepDemoDay,
      },
      _sum: {
        savedCount: true,
        likedCount: true,
        connectedCount: true,
        investedCount: true,
        referralCount: true,
        feedbackCount: true,
      },
    });

    const saved = agg._sum.savedCount ?? 0;
    const liked = agg._sum.likedCount ?? 0;
    const connected = agg._sum.connectedCount ?? 0;
    const invested = agg._sum.investedCount ?? 0;
    const referral = agg._sum.referralCount ?? 0;
    const feedback = agg._sum.feedbackCount ?? 0;
    const total = saved + liked + connected + invested + referral + feedback;

    return { saved, liked, connected, invested, referral, feedback, total };
  }

  async updateConfidentialityAcceptance(
    memberEmail: string,
    accepted: boolean,
    demoDayUidOrSlug: string
  ): Promise<{ success: boolean }> {
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);

    const member = await this.membersService.findMemberByEmail(memberEmail);
    if (!member) {
      throw new NotFoundException('Member not found');
    }

    const activeParticipant = await this.prisma.demoDayParticipant.findFirst({
      where: {
        demoDayUid: demoDay.uid,
        memberUid: member.uid,
        isDeleted: false,
      },
    });

    if (activeParticipant) {
      await this.prisma.demoDayParticipant.update({
        where: { uid: activeParticipant.uid },
        data: { confidentialityAccepted: accepted },
      });
      return { success: true };
    }

    const existingParticipant = await this.prisma.demoDayParticipant.findUnique({
      where: {
        demoDayUid_memberUid: {
          demoDayUid: demoDay.uid,
          memberUid: member.uid,
        },
      },
    });

    if (existingParticipant) {
      await this.prisma.demoDayParticipant.update({
        where: { uid: existingParticipant.uid },
        data: {
          confidentialityAccepted: accepted,
          isDeleted: false,
          deletedAt: null,
        },
      });
      return { success: true };
    }

    if (hasDemoDayAdminPermissionForHost(member, demoDay.host)) {
      await this.prisma.demoDayParticipant.create({
        data: {
          demoDayUid: demoDay.uid,
          memberUid: member.uid,
          type: 'SUPPORT',
          status: DemoDayParticipantStatus.ENABLED,
          isDemoDayAdmin: true,
          confidentialityAccepted: accepted,
        },
      });
      return { success: true };
    }

    throw new NotFoundException('Demo day participant not found');
  }

  async getTeamAnalytics(teamUid: string, demoDayUidOrSlug: string, callerEmail?: string) {
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);

    if (!callerEmail) {
      throw new ForbiddenException('Authentication required to access team analytics');
    }

    const caller = await this.prisma.member.findUnique({
      where: { email: callerEmail },
      select: {
        uid: true,
        memberPermissionsV2: { select: { permission: { select: { code: true } } } },
        policyAssignmentsV2: {
          select: {
            policy: { select: { policyPermissions: { select: { permission: { select: { code: true } } } } } },
          },
        },
        demoDayParticipants: {
          where: { demoDayUid: demoDay.uid, isDeleted: false },
          select: { teamUid: true, type: true, status: true },
        },
      },
    });

    if (!caller) {
      throw new NotFoundException('Member not found');
    }

    const permissionCodes = flattenPermissionCodesFromMemberRelations(caller);
    const isAdmin = hasDemoDayAdminPermissionForHost({ effectivePermissionCodes: permissionCodes }, demoDay.host);
    const isFounderOfTeam = caller.demoDayParticipants.some(
      (p) => p.teamUid === teamUid && p.type === 'FOUNDER' && p.status === 'ENABLED'
    );

    if (!isAdmin && !isFounderOfTeam) {
      throw new ForbiddenException("Only admins or this team's enabled founders can access this team's analytics");
    }

    // Find the fundraising profile for this team
    const fundraisingProfile = await this.prisma.teamFundraisingProfile.findUnique({
      where: {
        teamUid_demoDayUid: {
          teamUid,
          demoDayUid: demoDay.uid,
        },
      },
      select: {
        uid: true,
        team: {
          select: {
            uid: true,
            name: true,
          },
        },
      },
    });

    if (!fundraisingProfile) {
      throw new NotFoundException('Team fundraising profile not found for current demo day');
    }

    // Get all interest statistics for this team's fundraising profile
    const allStats = await this.prisma.demoDayExpressInterestStatistic.findMany({
      where: {
        demoDayUid: demoDay.uid,
        teamFundraisingProfileUid: fundraisingProfile.uid,
      },
      include: {
        member: {
          select: {
            uid: true,
            name: true,
            email: true,
            teamMemberRoles: {
              where: {
                investmentTeam: true,
              },
              include: {
                team: {
                  select: {
                    uid: true,
                    name: true,
                    isFund: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });

    // Calculate summary statistics
    const uniqueInvestors = new Set(allStats.map((s) => s.memberUid)).size;
    const totalLikes = allStats.filter((s) => s.liked).length;
    const totalConnections = allStats.filter((s) => s.connected).length;
    const totalInvestments = allStats.filter((s) => s.invested).length;
    const totalReferrals = allStats.filter((s) => s.referral).length;
    const totalFeedbacks = allStats.filter((s) => s.feedback).length;
    const totalEngagement = allStats.reduce((sum, s) => sum + s.totalCount, 0);

    // Build investor activity list
    const investorActivity = allStats
      .filter((s) => s.totalCount > 0) // Only show investors who have engaged
      .map((stat) => {
        const investmentTeamRole = stat.member.teamMemberRoles.find((role) => role.investmentTeam);
        const fundOrAngel = investmentTeamRole?.team;

        return {
          investorUid: stat.member.uid,
          investorName: stat.member.name,
          investorEmail: stat.member.email,
          fundOrAngel: fundOrAngel
            ? {
                uid: fundOrAngel.uid,
                name: fundOrAngel.name,
                isFund: fundOrAngel.isFund,
              }
            : null,
          activity: {
            liked: stat.liked,
            connected: stat.connected,
            invested: stat.invested,
            referral: stat.referral,
            feedback: stat.feedback,
          },
          date: stat.updatedAt,
        };
      });

    // Group engagement by time
    // Use Event table for time-series data, but only count first occurrence of each action per investor
    const engagementOverTime = await this.prisma.$queryRaw<
      Array<{ hour: Date; likes: bigint; connects: bigint; invests: bigint; referrals: bigint; feedbacks: bigint }>
    >`
      WITH first_events AS (
        SELECT DISTINCT ON ("userId", props->>'teamUid', props->>'interestType')
          "userId",
          props->>'interestType' as interest_type,
          props->>'teamUid' as team_uid,
          ts
        FROM "Event"
        WHERE "eventType" = 'demo-day-express-interest'
          AND props->>'demoDayUid' = ${demoDay.uid}
          AND props->>'teamUid' = ${fundraisingProfile.team.uid}
        ORDER BY "userId", props->>'teamUid', props->>'interestType', ts
      )
      SELECT
        DATE_TRUNC('hour', ts) as hour,
        COUNT(*) FILTER (WHERE interest_type = 'like') as likes,
        COUNT(*) FILTER (WHERE interest_type = 'connect') as connects,
        COUNT(*) FILTER (WHERE interest_type = 'invest') as invests,
        COUNT(*) FILTER (WHERE interest_type = 'referral') as referrals,
        COUNT(*) FILTER (WHERE interest_type = 'feedback') as feedbacks
      FROM first_events
      GROUP BY DATE_TRUNC('hour', ts)
      ORDER BY hour
    `;

    return {
      team: {
        uid: fundraisingProfile.team.uid,
        name: fundraisingProfile.team.name,
      },
      demoDay: {
        uid: demoDay.uid,
        title: demoDay.title,
      },
      summary: {
        totalEngagement,
        uniqueInvestors,
        likes: totalLikes,
        connections: totalConnections,
        investments: totalInvestments,
        referrals: totalReferrals,
        feedbacks: totalFeedbacks,
      },
      engagementOverTime: engagementOverTime.map((row) => ({
        timestamp: row.hour,
        likes: Number(row.likes),
        connects: Number(row.connects),
        invests: Number(row.invests),
        referrals: Number(row.referrals),
        feedbacks: Number(row.feedbacks),
      })),
      investorActivity,
    };
  }

  async createFeedback(
    memberEmail: string,
    feedbackData: {
      rating: number;
      qualityComments?: string | null;
      improvementComments?: string | null;
      comment?: string | null;
      issues: string[];
    },
    demoDayUidOrSlug: string
  ) {
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);

    const member = await this.prisma.member.findUnique({
      where: { email: memberEmail },
      select: { uid: true },
    });

    if (!member) {
      throw new NotFoundException('Member not found');
    }

    // Create feedback (multiple submissions allowed)
    const feedback = await this.prisma.demoDayFeedback.create({
      data: {
        demoDayUid: demoDay.uid,
        memberUid: member.uid,
        rating: feedbackData.rating,
        qualityComments: feedbackData.qualityComments || null,
        improvementComments: feedbackData.improvementComments || null,
        comment: feedbackData.comment || null,
        issues: feedbackData.issues,
      },
    });

    // Track analytics event
    await this.analyticsService.trackEvent({
      name: 'demo-day-feedback-submitted',
      distinctId: member.uid,
      properties: {
        demoDayUid: demoDay.uid,
        feedbackUid: feedback.uid,
        rating: feedback.rating,
        hasComment: !!feedback.comment,
        hasQualityComments: !!feedback.qualityComments,
        hasImprovementComments: !!feedback.improvementComments,
        qualityComments: feedback.qualityComments,
        improvementComments: feedback.improvementComments,
        issuesCount: feedback.issues.length,
        issues: feedback.issues,
      },
    });

    return feedback;
  }

  async submitInvestorApplication(
    applicationData: CreateDemoDayInvestorApplicationDto,
    demoDayUidOrSlug: string,
    actorEmail?: string
  ) {
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUidOrSlug);

    // Check if demo day is accepting applications
    if (
      demoDay.status !== DemoDayStatus.REGISTRATION_OPEN &&
      demoDay.status !== DemoDayStatus.EARLY_ACCESS &&
      demoDay.status !== DemoDayStatus.ACTIVE
    ) {
      throw new BadRequestException('Demo day is not currently accepting applications');
    }

    const normalizedEmail = applicationData.email.toLowerCase().trim();

    this.logger.debug(
      `[submitInvestorApplication] start demoDay=${demoDay.uid} slug=${demoDay.slugURL} email=${normalizedEmail} ` +
        `isTeamNew=${!!applicationData.isTeamNew} teamUid=${applicationData.teamUid ?? '-'} projectUid=${
          applicationData.projectUid ?? '-'
        }`
    );

    // Check if a member already exists
    let member = await this.prisma.member.findFirst({
      where: {
        email: {
          equals: normalizedEmail,
          mode: 'insensitive',
        },
      },
      select: {
        uid: true,
        email: true,
        investorProfile: true,
        linkedinHandler: true,
        demoDayParticipants: {
          where: {
            demoDayUid: demoDay.uid,
            isDeleted: false,
          },
        },
      },
    });

    // An existing account may only be modified by its own authenticated owner.
    if (member && actorEmail?.toLowerCase().trim() !== normalizedEmail) {
      throw new ForbiddenException('An account with this email already exists. Sign in with it to apply.');
    }

    let isNewMember = false;

    // If a member doesn't exist, create a new member.
    if (!member) {
      isNewMember = true;

      this.logger.debug(
        `[submitInvestorApplication] creating new member demoDay=${demoDay.uid} email=${normalizedEmail}`
      );

      member = await this.prisma.member.create({
        data: {
          email: normalizedEmail,
          name: applicationData.name,
          signUpSource: `demoday-${demoDay.slugURL}`,
          linkedinHandler: applicationData.linkedinProfile,
          role: applicationData.role?.trim(),
        },
        select: {
          uid: true,
          email: true,
          investorProfile: true,
          linkedinHandler: true,
          demoDayParticipants: {
            where: {
              demoDayUid: demoDay.uid,
              isDeleted: false,
            },
          },
        },
      });

      // If a teamUid is provided, create TeamMemberRole
      // Check if TeamMemberRole already exists for this member-team combination
      if (!applicationData.isTeamNew && applicationData.teamUid) {
        const existingRole = await this.prisma.teamMemberRole.findUnique({
          where: {
            memberUid_teamUid: {
              memberUid: member.uid,
              teamUid: applicationData.teamUid,
            },
          },
        });

        // Only create if it doesn't exist
        if (!existingRole) {
          await this.prisma.teamMemberRole.create({
            data: {
              memberUid: member.uid,
              teamUid: applicationData.teamUid,
              role: applicationData.role,
              investmentTeam: true,
              mainTeam: true,
            },
          });
        }
      }

      // If a projectUid is provided, create ProjectContribution
      if (applicationData.projectUid) {
        const existingContribution = await this.prisma.projectContribution.findFirst({
          where: {
            memberUid: member.uid,
            projectUid: applicationData.projectUid,
          },
        });

        if (!existingContribution) {
          await this.prisma.projectContribution.create({
            data: {
              memberUid: member.uid,
              projectUid: applicationData.projectUid,
              role: applicationData.role,
              currentProject: true,
            },
          });
        }
      }
    } else {
      await this.prisma.member.update({
        where: { uid: member.uid },
        data: {
          linkedinHandler: applicationData.linkedinProfile || member.linkedinHandler,
          role: applicationData.role?.trim(),
        },
      });

      this.logger.debug(`[submitInvestorApplication] existing member found uid=${member.uid} email=${normalizedEmail}`);
    }

    // ===========================
    // create NEW TEAM also for existing/logged-in member
    // set member as team lead
    // ===========================
    let createdTeamUid: string | null = null;
    let createdTeamName: string | null = null;

    if (applicationData.isTeamNew && applicationData.team?.name?.trim()) {
      const teamName = applicationData.team.name.trim();
      const teamWebsite = applicationData.team.website?.trim() || null;

      this.logger.log(
        `[submitInvestorApplication] creating NEW team for member uid=${member.uid} name="${teamName}" website=${
          teamWebsite ?? '-'
        }`
      );

      const existingTeam = await this.prisma.team.findFirst({
        where: {
          name: {
            equals: teamName,
            mode: 'insensitive',
          },
        },
      });

      if (existingTeam) {
        throw new BadRequestException(
          `Team '${teamName}' already exists. Please use a different name or select the existing team.`
        );
      }

      const createdTeam = await this.prisma.team.create({
        data: {
          name: teamName,
          website: teamWebsite,
        },
        select: {
          uid: true,
          name: true,
        },
      });

      createdTeamUid = createdTeam.uid;
      createdTeamName = createdTeam.name;

      // Ensure membership exists (safe for retries)
      const existingRoles = await this.prisma.teamMemberRole.findMany({
        where: {
          memberUid: member.uid,
        },
      });
      const existingMainTeamRole = existingRoles.find((r) => r.mainTeam);
      const existingRole = existingRoles.find((r) => r.teamUid === createdTeam.uid);

      if (!existingRole) {
        await this.prisma.teamMemberRole.create({
          data: {
            memberUid: member.uid,
            teamUid: createdTeam.uid,
            role: applicationData.role,
            investmentTeam: true,
            mainTeam: !existingMainTeamRole,
            teamLead: true,
          },
        });

        this.logger.log(
          `[submitInvestorApplication] created TeamMemberRole for NEW team teamUid=${createdTeam.uid} memberUid=${member.uid} mainTeam=true`
        );
      } else {
        this.logger.log(
          `[submitInvestorApplication] TeamMemberRole already exists for NEW team teamUid=${createdTeam.uid} memberUid=${member.uid}`
        );
      }
    }

    // Create or update investor profile
    if (!member.investorProfile) {
      const investorProfile = await this.prisma.investorProfile.create({
        data: {
          memberUid: member.uid,
          investmentFocus: [], // Will be filled in later by the investor
          secRulesAccepted: applicationData.isAccreditedInvestor ?? false,
          secRulesAcceptedAt: applicationData.isAccreditedInvestor ? new Date() : null,
        },
      });

      // Link investor profile to member
      await this.prisma.member.update({
        where: { uid: member.uid },
        data: { investorProfileId: investorProfile.uid },
      });

      this.logger.debug(
        `[submitInvestorApplication] investorProfile created uid=${investorProfile.uid} memberUid=${member.uid}`
      );
    } else if (applicationData.isAccreditedInvestor && !member.investorProfile.secRulesAccepted) {
      // Update existing profile if user accepted accredited investor terms
      await this.prisma.investorProfile.update({
        where: { uid: member.investorProfile.uid },
        data: {
          secRulesAccepted: true,
          secRulesAcceptedAt: new Date(),
        },
      });

      this.logger.debug(
        `[submitInvestorApplication] investorProfile updated secRulesAccepted=true memberUid=${member.uid}`
      );
    }

    // Check if already a participant for this demo day
    if (member.demoDayParticipants && member.demoDayParticipants.length > 0) {
      this.logger.warn(
        `[submitInvestorApplication] already applied demoDay=${demoDay.uid} memberUid=${member.uid} email=${normalizedEmail}`
      );
      throw new BadRequestException('You have already submitted an application for this demo day');
    }

    // Align with other signup paths (MembersService.createMember, demo-day addParticipant):
    // every member must have a MemberApproval row for RBAC / access-control-v2 consistency.
    // Investor demo-day policies are applied when the participant becomes ENABLED (see updateParticipant).
    await this.memberApprovalsService.ensureApprovalExists(member.uid);

    // If a teamUid is provided (existing team path), create TeamMemberRole
    if (!applicationData.isTeamNew && applicationData.teamUid) {
      const existingRole = await this.prisma.teamMemberRole.findUnique({
        where: {
          memberUid_teamUid: {
            memberUid: member.uid,
            teamUid: applicationData.teamUid,
          },
        },
      });

      // Only create if it doesn't exist
      if (!existingRole) {
        await this.prisma.teamMemberRole.create({
          data: {
            memberUid: member.uid,
            teamUid: applicationData.teamUid,
            role: applicationData.role,
            investmentTeam: true,
            mainTeam: true,
          },
        });

        this.logger.debug(
          `[submitInvestorApplication] created TeamMemberRole for existing team teamUid=${applicationData.teamUid} memberUid=${member.uid}`
        );
      } else {
        this.logger.debug(
          `[submitInvestorApplication] TeamMemberRole already exists for existing team teamUid=${applicationData.teamUid} memberUid=${member.uid}`
        );
      }
    }

    // Create a demo day participant with PENDING status
    const participant = await this.prisma.demoDayParticipant.create({
      data: {
        demoDayUid: demoDay.uid,
        memberUid: member.uid,
        type: 'INVESTOR',
        status: 'PENDING', // Pending approval from admin
      },
    });

    this.logger.debug(
      `[submitInvestorApplication] participant created uid=${participant.uid} demoDay=${demoDay.uid} memberUid=${member.uid} status=PENDING`
    );

    // Track analytics event
    await this.analyticsService.trackEvent({
      name: 'demo-day-investor-application-submitted',
      distinctId: member.uid,
      properties: {
        demoDayUid: demoDay.uid,
        participantUid: participant.uid,
        email: normalizedEmail,
        name: applicationData.name,
        role: applicationData.role,
        teamUid: applicationData.teamUid,
        linkedinProfile: applicationData.linkedinProfile,
        isAccreditedInvestor: applicationData.isAccreditedInvestor ?? false,
        isNewMember,
      },
    });

    let resolvedTeamName: string | null =
      applicationData.isTeamNew && applicationData.team?.name?.trim() ? applicationData.team.name.trim() : null;

    if (!resolvedTeamName && createdTeamName) {
      resolvedTeamName = createdTeamName;
    }

    if (!resolvedTeamName && applicationData.teamUid) {
      const team = await this.prisma.team.findUnique({
        where: { uid: applicationData.teamUid },
        select: { name: true },
      });
      resolvedTeamName = team?.name ?? null;
    }

    await this.sendTelegramNewDemoDayApplicationAlert({
      demoDay: { uid: demoDay.uid, slugURL: demoDay.slugURL, title: demoDay.title, host: demoDay.host },
      participantUid: participant.uid,
      memberUid: member.uid,
      applicantName: applicationData.name ?? null,
      applicantEmail: normalizedEmail,
      role: applicationData.role ?? null,
      teamName: resolvedTeamName,
      teamUid: createdTeamUid ?? applicationData.teamUid ?? null,
      applicationStartDate: participant.createdAt,
      isNewMember,
    });

    this.logger.debug(
      `[submitInvestorApplication] done participantUid=${participant.uid} isNewMember=${isNewMember} createdTeamUid=${
        createdTeamUid ?? '-'
      }`
    );

    return {
      memberUid: member.uid,
      participantUid: participant.uid,
      isNewMember: isNewMember,
    };
  }

  /**
   * Check if a member has access to a specific demo day and determine their access level
   * @param memberEmail - Email of the member to check
   * @param demoDayUid - UID of the demo day
   * @returns Participant UID and admin status
   * @throws ForbiddenException if the member has no access
   */
  async checkDemoDayAccess(
    memberEmail: string,
    demoDayUid: string
  ): Promise<{ participantUid: string; isAdmin: boolean; isViewOnlyAdmin: boolean }> {
    const member = await this.membersService.findMemberByEmail(memberEmail);

    if (!member) {
      throw new ForbiddenException('No demo day access');
    }

    const demoDay = await this.prisma.demoDay.findUnique({
      where: { uid: demoDayUid },
      select: {
        uid: true,
        host: true,
      },
    });

    if (!demoDay) {
      throw new ForbiddenException('No demo day access');
    }

    // 1) Member-level Demo Day admin access comes from RBAC v2.1 permissions only.
    if (hasDemoDayAdminPermissionForHost(member, demoDay.host)) {
      return { participantUid: member.uid, isAdmin: true, isViewOnlyAdmin: false };
    }

    // 2) Participant-level demo day admin (existing behavior based on DemoDayParticipant)
    const hasParticipantAdminAccess = await this.isDemoDayAdmin(member.uid, demoDayUid);
    if (hasParticipantAdminAccess) {
      return { participantUid: member.uid, isAdmin: true, isViewOnlyAdmin: false };
    }

    // 3) Participant-level read-only admin
    const hasReadOnlyAdminAccess = await this.isDemoDayReadOnlyAdmin(member.uid, demoDayUid);
    if (hasReadOnlyAdminAccess) {
      return { participantUid: member.uid, isAdmin: false, isViewOnlyAdmin: true };
    }

    // 4) Regular participant access
    const participantAccess = await this.prisma.member.findUnique({
      where: { uid: member.uid },
      select: {
        demoDayParticipants: {
          where: {
            demoDayUid: demoDayUid,
            isDeleted: false,
            status: 'ENABLED',
          },
          select: { uid: true },
          take: 1,
        },
      },
    });

    if (participantAccess && participantAccess.demoDayParticipants.length > 0) {
      return { participantUid: member.uid, isAdmin: false, isViewOnlyAdmin: false };
    }

    // 5) No access
    throw new ForbiddenException('No demo day access');
  }

  // Private helper methods

  private async getQualifiedInvestorsCount(): Promise<number> {
    return this.prisma.member.count({
      where: {
        AND: [
          {
            OR: [
              {
                memberPermissionsV2: {
                  some: {
                    permission: {
                      code: MEMBER_PERMISSIONS.INVESTOR_MANAGE,
                    },
                  },
                },
              },
              {
                policyAssignmentsV2: {
                  some: {
                    policy: {
                      policyPermissions: {
                        some: {
                          permission: {
                            code: MEMBER_PERMISSIONS.INVESTOR_MANAGE,
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
          {
            memberApproval: {
              state: 'APPROVED',
            },
          },
          {
            OR: [
              {
                investorProfile: {
                  secRulesAccepted: true,
                },
              },
              {
                investorProfile: {
                  type: { not: null },
                },
              },
            ],
          },
          {
            OR: [
              {
                investorProfile: {
                  OR: [{ type: { not: 'FUND' } }, { type: { equals: null } }],
                },
              },
              {
                AND: [
                  {
                    investorProfile: {
                      type: 'FUND',
                    },
                  },
                  {
                    teamMemberRoles: {
                      some: {
                        investmentTeam: true,
                        team: {
                          isFund: true,
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
          {
            OR: [
              {
                investorProfile: {
                  OR: [{ type: { not: 'ANGEL' } }, { type: { equals: null } }],
                },
              },
              {
                AND: [
                  {
                    investorProfile: {
                      type: 'ANGEL',
                    },
                  },
                  {
                    investorProfile: {
                      OR: [
                        {
                          investInStartupStages: { isEmpty: false },
                        },
                        {
                          typicalCheckSize: { not: null, gt: 0 },
                        },
                        {
                          investmentFocus: { isEmpty: false },
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
          {
            OR: [
              {
                investorProfile: {
                  OR: [{ type: { not: 'ANGEL_AND_FUND' } }, { type: { equals: null } }],
                },
              },
              {
                AND: [
                  {
                    investorProfile: {
                      type: 'ANGEL_AND_FUND',
                    },
                  },
                  {
                    OR: [
                      {
                        teamMemberRoles: {
                          some: {
                            investmentTeam: true,
                            team: {
                              isFund: true,
                            },
                          },
                        },
                      },
                      {
                        investorProfile: {
                          OR: [
                            {
                              investInStartupStages: { isEmpty: false },
                            },
                            {
                              typicalCheckSize: { not: null, gt: 0 },
                            },
                            {
                              investmentFocus: { isEmpty: false },
                            },
                          ],
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
  }

  private async getTeamsCountForDemoDay(demoDayUid: string): Promise<number> {
    return this.prisma.teamFundraisingProfile.count({
      where: {
        demoDayUid,
        status: 'PUBLISHED',
        onePagerUploadUid: { not: null },
        videoUploadUid: { not: null },
        team: {
          accessLevel: { not: 'L0' },
          demoDayParticipants: {
            some: {
              demoDayUid,
              isDeleted: false,
              status: 'ENABLED',
              type: 'FOUNDER',
            },
          },
        },
      },
    });
  }

  // Public for Husky's demo-day tool, which needs the same completed-demo-day
  // roster `getDemoDayAccess` already exposes publicly (even to anonymous
  // callers) rather than re-deriving the PUBLISHED/founder-participant filter.
  async getParticipatingTeamsForCompletedDemoDay(
    demoDayUid: string,
    memberEmail: string | null
  ): Promise<ParticipatingTeam[]> {
    const profiles = await this.prisma.teamFundraisingProfile.findMany({
      where: {
        demoDayUid,
        status: 'PUBLISHED',
        onePagerUploadUid: { not: null },
        videoUploadUid: { not: null },
        team: {
          accessLevel: { not: 'L0' },
          demoDayParticipants: {
            some: {
              demoDayUid,
              isDeleted: false,
              status: 'ENABLED',
              type: 'FOUNDER',
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        team: {
          select: {
            uid: true,
            name: true,
            shortDescription: true,
            logo: { select: { url: true } },
            _count: { select: { newsItems: true } },
          },
        },
      },
    });

    let followedTeamUids = new Set<string>();
    if (memberEmail) {
      const member = await this.membersService.findMemberByEmail(memberEmail);
      if (member) {
        followedTeamUids = await this.followsService.getFollowedTeamUids(member.uid);
      }
    }

    return profiles.map(({ team }) => ({
      uid: team.uid,
      name: team.name,
      shortDescription: team.shortDescription ?? null,
      logoUrl: team.logo?.url ?? null,
      isFollowing: followedTeamUids.has(team.uid),
      newsCount: team._count.newsItems,
    }));
  }

  private async getMemberWithDemoDayParticipants(memberEmail: string, demoDayUid?: string) {
    return this.prisma.member.findUnique({
      where: { email: memberEmail.toLowerCase().trim() },
      select: {
        uid: true,
        memberApproval: {
          select: {
            state: true,
          },
        },
        memberRoles: {
          select: {
            name: true,
          },
        },
        memberPermissionsV2: { select: { permission: { select: { code: true } } } },
        policyAssignmentsV2: {
          select: {
            policy: {
              select: {
                policyPermissions: { select: { permission: { select: { code: true } } } },
              },
            },
          },
        },
        demoDayParticipants: {
          where: demoDayUid
            ? {
                demoDayUid,
                isDeleted: false,
              }
            : {
                isDeleted: false,
              },
          select: {
            uid: true,
            demoDayUid: true,
            status: true,
            type: true,
            isDemoDayAdmin: true,
            isDemoDayReadOnlyAdmin: true,
            hasEarlyAccess: true,
            confidentialityAccepted: true,
          },
        },
      },
    });
  }

  /**
   * Check if a member has demo day admin access for a specific demo day.
   * A member has demo day admin access if they:
   * - Have directory.admin.full, OR
   * - Have demoday.admin.all, OR
   * - Have the host-specific demoday.admin.<host> permission
   *
   * Note: Participant-level isDemoDayAdmin is checked separately in getDemoDayAccess
   *
   * @param member - Member with effective RBAC v2.1 permission codes
   * @param demoDayHost - The host of the demo day to check access for
   */
  private hasDemoDayAdminAccess(
    member: MemberWithRoles &
      MemberPermissionRelations & {
        demoDayAdminScopes?: { scopeValue: string }[];
      },
    demoDayHost?: string | null
  ): boolean {
    const merged = Array.from(
      new Set([...(member.effectivePermissionCodes ?? []), ...flattenPermissionCodesFromMemberRelations(member)])
    );
    return hasDemoDayAdminPermissionForHost({ effectivePermissionCodes: merged } as MemberWithRoles, demoDayHost);
  }

  /**
   * Check if a member has admin access to a demo day
   * @param memberUid - UID of the member
   * @param demoDayUid - UID of the demo day
   * @returns True if the member has admin access
   */
  private async isDemoDayAdmin(memberUid: string, demoDayUid: string): Promise<boolean> {
    const participant = await this.prisma.demoDayParticipant.findFirst({
      where: {
        demoDayUid: demoDayUid,
        memberUid: memberUid,
        status: 'ENABLED',
        isDeleted: false,
      },
    });

    return participant?.isDemoDayAdmin || false;
  }

  /**
   * Check if a member has read-only admin access to a demo day
   * @param memberUid - UID of the member
   * @param demoDayUid - UID of the demo day
   * @returns True if the member has read-only admin access
   */
  private async isDemoDayReadOnlyAdmin(memberUid: string, demoDayUid: string): Promise<boolean> {
    const participant = await this.prisma.demoDayParticipant.findFirst({
      where: {
        demoDayUid: demoDayUid,
        memberUid: memberUid,
        status: 'ENABLED',
        isDeleted: false,
      },
    });

    return participant?.isDemoDayReadOnlyAdmin || false;
  }

  /**
   * Preview what notification would be sent if the demo day is updated.
   * Returns { willSend: false, reason } if no notification would be sent.
   * Returns { willSend: true, title, description } if a notification would be sent.
   */
  async previewStatusNotification(
    demoDayUidOrSlug: string,
    newStatus: DemoDayStatus,
    newNotificationsEnabled: boolean,
    actorEmail?: string,
    adminJwt?: { memberUid?: string; uid?: string }
  ): Promise<{ willSend: boolean; title?: string; description?: string; reason?: string }> {
    await this.assertActorCanManageDemoDayOrThrow(actorEmail, adminJwt, demoDayUidOrSlug);

    const demoDay = await this.prisma.demoDay.findFirst({
      where: {
        OR: [{ uid: demoDayUidOrSlug }, { slugURL: demoDayUidOrSlug }],
        isDeleted: false,
      },
      select: {
        uid: true,
        title: true,
        slugURL: true,
        status: true,
        notificationsEnabled: true,
        startDate: true,
      },
    });

    if (!demoDay) {
      return { willSend: false, reason: 'Demo day not found' };
    }

    // Determine effective values after the update
    const effectiveStatus = newStatus || demoDay.status;
    const effectiveNotificationsEnabled = newNotificationsEnabled ?? demoDay.notificationsEnabled;

    // Check eligibility
    const eligibility = await this.checkNotificationEligibility(
      demoDay.uid,
      effectiveStatus,
      effectiveNotificationsEnabled,
      {
        currentStatus: demoDay.status,
        currentNotificationsEnabled: demoDay.notificationsEnabled,
      }
    );

    if (!eligibility.eligible) {
      return { willSend: false, reason: eligibility.reason };
    }

    // Get the notification content
    const content = this.getDemoDayNotificationContent({
      title: demoDay.title,
      status: effectiveStatus,
      startDate: demoDay.startDate,
    });

    return {
      willSend: true,
      title: content.title,
      description: content.description,
    };
  }

  /**
   * Check if a notification should be sent for a demo day status.
   */
  private async checkNotificationEligibility(
    demoDayUid: string,
    status: DemoDayStatus,
    notificationsEnabled: boolean,
    previous?: { currentStatus: DemoDayStatus; currentNotificationsEnabled: boolean }
  ): Promise<{ eligible: boolean; reason?: string }> {
    if (!notificationsEnabled) {
      return { eligible: false, reason: 'Notifications are disabled' };
    }

    if (!NOTIFIABLE_STATUSES.includes(status)) {
      return { eligible: false, reason: `Status "${status}" does not trigger notifications` };
    }

    // If we have previous state, check if there's an actual change that triggers notification
    if (previous) {
      const isStatusChanging = status !== previous.currentStatus;
      const isEnablingNotifications = notificationsEnabled && !previous.currentNotificationsEnabled;

      if (!isStatusChanging && !isEnablingNotifications) {
        return { eligible: false, reason: 'No changes that trigger notifications' };
      }
    }

    // Check if notification was already sent for this status
    const alreadySent = await this.hasNotificationBeenSent(demoDayUid, status);
    if (alreadySent) {
      return { eligible: false, reason: `Notification for "${status}" was already sent` };
    }

    return { eligible: true };
  }

  /**
   * Check if a notification has been sent for a demo day and status.
   */
  private async hasNotificationBeenSent(demoDayUid: string, status: DemoDayStatus): Promise<boolean> {
    const notification = await this.prisma.pushNotification.findFirst({
      where: {
        category: PushNotificationCategory.DEMO_DAY_ANNOUNCEMENT,
        isPublic: true,
        metadata: {
          path: ['demoDayUid'],
          equals: demoDayUid,
        },
        AND: {
          metadata: {
            path: ['status'],
            equals: status,
          },
        },
      },
    });
    return !!notification;
  }

  /**
   * Send Demo Day announcement notification.
   * Uses checkNotificationEligibility to determine if notification should be sent.
   */
  private async sendDemoDayStatusNotification(demoDay: {
    uid: string;
    title: string;
    slugURL: string;
    status: DemoDayStatus;
    notificationsEnabled: boolean;
    startDate: Date;
  }): Promise<void> {
    const eligibility = await this.checkNotificationEligibility(
      demoDay.uid,
      demoDay.status,
      demoDay.notificationsEnabled
    );

    if (!eligibility.eligible) {
      this.logger.log(`Skipping notification for Demo Day ${demoDay.uid}: ${eligibility.reason}`);
      return;
    }

    // Build and send notification
    const content = this.getDemoDayNotificationContent(demoDay);

    try {
      await this.pushNotificationsService.create({
        category: PushNotificationCategory.DEMO_DAY_ANNOUNCEMENT,
        title: content.title,
        description: content.description,
        link: `demoday/${demoDay.slugURL}`,
        metadata: {
          demoDayUid: demoDay.uid,
          demoDayTitle: demoDay.title,
          status: demoDay.status,
        },
        isPublic: true,
      });

      this.logger.debug(`Demo Day notification sent for ${demoDay.uid} status ${demoDay.status}`);
    } catch (error) {
      this.logger.error(`Failed to send Demo Day notification: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Get notification title and description based on Demo Day status.
   */
  private getDemoDayNotificationContent(demoDay: { title: string; status: DemoDayStatus; startDate: Date }): {
    title: string;
    description: string;
  } {
    const formattedDate = demoDay.startDate.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });

    switch (demoDay.status) {
      case DemoDayStatus.UPCOMING:
        return {
          title: `${demoDay.title}`,
          description: `Upcoming: ${demoDay.title} starts ${formattedDate}`,
        };

      case DemoDayStatus.REGISTRATION_OPEN:
        return {
          title: `${demoDay.title}`,
          description: `Registration is now open for ${demoDay.title}!`,
        };

      case DemoDayStatus.EARLY_ACCESS:
        return {
          title: `${demoDay.title}`,
          description: `Open now: You have early access to ${demoDay.title}!`,
        };

      case DemoDayStatus.ACTIVE:
        return {
          title: `${demoDay.title}`,
          description: `${demoDay.title} is now live!`,
        };

      default:
        return {
          title: `${demoDay.title}`,
          description: `${demoDay.title} has been updated.`,
        };
    }
  }

  private buildAdminDemoDayLink(demoDaySlugURL: string): string | null {
    const base = process.env.WEB_ADMIN_UI_BASE_URL?.replace(/\/+$/, '');
    if (!base) return null;

    return `${base}/demo-days/${encodeURIComponent(demoDaySlugURL)}`;
  }

  // Dashboard Whitelist methods

  /**
   * Get all whitelisted members for a demo day's founder dashboard
   */
  async getDashboardWhitelist(
    demoDayUid: string,
    actorEmail?: string,
    adminJwt?: { memberUid?: string; uid?: string }
  ) {
    await this.assertActorCanManageDemoDayOrThrow(actorEmail, adminJwt, demoDayUid);

    // Get demo day to retrieve host
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUid);

    // Query MemberDemoDayAdminScope WHERE scopeType='DASHBOARD_WHITELIST' AND scopeValue=demoDay.host
    const whitelistScopes = await this.prisma.memberDemoDayAdminScope.findMany({
      where: {
        scopeType: 'DASHBOARD_WHITELIST',
        scopeValue: demoDay.host,
      },
      include: {
        member: {
          select: {
            uid: true,
            name: true,
            email: true,
            image: {
              select: {
                url: true,
              },
            },
            teamMemberRoles: {
              where: {
                mainTeam: true,
              },
              select: {
                team: {
                  select: {
                    name: true,
                  },
                },
              },
              take: 1,
            },
          },
        },
      },
    });

    // Get demo day participants to check participant type/status
    const memberUids = whitelistScopes.map((scope) => scope.memberUid);
    const participants = await this.prisma.demoDayParticipant.findMany({
      where: {
        demoDayUid,
        memberUid: { in: memberUids },
        isDeleted: false,
      },
      select: {
        memberUid: true,
        type: true,
        status: true,
      },
    });

    const participantMap = new Map(participants.map((p) => [p.memberUid, p]));

    return whitelistScopes.map((scope) => {
      const participant = participantMap.get(scope.memberUid);
      const teamName = scope.member.teamMemberRoles[0]?.team?.name || null;

      return {
        memberUid: scope.memberUid,
        member: {
          uid: scope.member.uid,
          name: scope.member.name,
          email: scope.member.email || '',
          imageUrl: scope.member.image?.url || null,
        },
        participantType: (participant?.type || 'NONE') as 'INVESTOR' | 'FOUNDER' | 'SUPPORT' | 'NONE',
        participantStatus: (participant?.status || 'NONE') as 'PENDING' | 'INVITED' | 'ENABLED' | 'DISABLED' | 'NONE',
        teamName,
      };
    });
  }

  /**
   * Add a member to the dashboard whitelist for a demo day
   */
  async addToDashboardWhitelist(
    demoDayUid: string,
    memberUid: string,
    actorEmail?: string,
    adminJwt?: { memberUid?: string; uid?: string }
  ) {
    await this.assertActorCanManageDemoDayOrThrow(actorEmail, adminJwt, demoDayUid);

    // Get demo day to retrieve host
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUid);

    // Verify member exists
    const member = await this.prisma.member.findUnique({
      where: { uid: memberUid },
      select: { uid: true },
    });

    if (!member) {
      throw new NotFoundException(`Member with uid ${memberUid} not found`);
    }

    // Check if already whitelisted (using host as scopeValue)
    const existing = await this.prisma.memberDemoDayAdminScope.findFirst({
      where: {
        memberUid,
        scopeType: 'DASHBOARD_WHITELIST',
        scopeValue: demoDay.host,
      },
    });

    if (existing) {
      throw new ConflictException('Member is already whitelisted for this demo day');
    }

    // Create the whitelist scope using host as scopeValue
    await this.prisma.memberDemoDayAdminScope.create({
      data: {
        memberUid,
        scopeType: 'DASHBOARD_WHITELIST',
        scopeValue: demoDay.host,
      },
    });

    return { success: true };
  }

  /**
   * Remove a member from the dashboard whitelist for a demo day
   */
  async removeFromDashboardWhitelist(
    demoDayUid: string,
    memberUid: string,
    actorEmail?: string,
    adminJwt?: { memberUid?: string; uid?: string }
  ) {
    await this.assertActorCanManageDemoDayOrThrow(actorEmail, adminJwt, demoDayUid);

    // Get demo day to retrieve host
    const demoDay = await this.getDemoDayByUidOrSlug(demoDayUid);

    // Find the whitelist scope using host as scopeValue
    const scope = await this.prisma.memberDemoDayAdminScope.findFirst({
      where: {
        memberUid,
        scopeType: 'DASHBOARD_WHITELIST',
        scopeValue: demoDay.host,
      },
    });

    if (!scope) {
      throw new NotFoundException('Member is not whitelisted for this demo day');
    }

    // Delete the scope
    await this.prisma.memberDemoDayAdminScope.delete({
      where: { id: scope.id },
    });

    return { success: true };
  }

  private async sendTelegramNewDemoDayApplicationAlert(args: {
    demoDay: { uid: string; slugURL: string; title: string; host?: string | null };
    applicationStartDate: Date;
    participantUid: string;
    memberUid: string;
    applicantName: string | null;
    applicantEmail: string;
    role?: string | null;
    teamName?: string | null;
    teamUid?: string | null;
    isNewMember?: boolean;
  }): Promise<void> {
    const adminLink = this.buildAdminDemoDayLink(args.demoDay.slugURL);

    const { channelType, applicationDate } = resolveChannelTypeAndApplicationDate({
      host: args.demoDay.host,
      applicationStartDate: args.applicationStartDate,
    });

    this.logger.log(
      `demoDayApplication: channel=${channelType}, host="${
        args.demoDay.host ?? ''
      }", applicationDate=${applicationDate}`
    );

    const userType = args.isNewMember ? 'new' : 'returning';
    try {
      await this.notificationServiceClient.sendTelegramOutboxMessage({
        channelType,
        text: [
          `🔔 New Demo Day Application`,
          `User type: ${userType} (investor)`,
          `Application Date: ${applicationDate}`,
          `Host: ${args.demoDay.host ?? '-'}`,
          `Name: ${args.applicantName ?? '-'}`,
          `Email: ${args.applicantEmail ?? '-'}`,
          `Role: ${args.role ?? '-'} @ Team: ${args.teamName ?? '-'}`,
          adminLink ? `Open in Admin: ${adminLink}` : 'Open in Admin: -',
        ].join('\n'),
        meta: {
          source: 'demo-day-application',
          demoDayUid: args.demoDay.uid,
          demoDaySlugURL: args.demoDay.slugURL,
          demoDayTitle: args.demoDay.title,
          demoDayHost: args.demoDay.host ?? null,
          applicationStartDate: args.applicationStartDate.toISOString(),
          applicationDate,
          participantUid: args.participantUid,
          memberUid: args.memberUid,
          name: args.applicantName,
          email: args.applicantEmail,
          teamUid: args.teamUid ?? null,
          teamRole: args.role ?? null,
          teamName: args.teamName ?? null,
          adminLink,
          channelType,
          isNewMember: args.isNewMember ?? false,
        },
      });
    } catch (e) {
      this.logger.warn(
        `Failed to send Telegram alert for demo-day application. demoDayUid=${args.demoDay.uid}, participantUid=${args.participantUid}. ` +
          (e instanceof Error ? e.message : String(e))
      );
    }
  }
}
