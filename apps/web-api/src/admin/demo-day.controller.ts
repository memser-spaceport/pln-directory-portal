import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Patch,
  UseGuards,
  UsePipes,
  Req,
  CacheTTL,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { DemoDayAdminAuthGuard, DemoDayReadAuthGuard } from '../guards/admin-auth.guard';
import { DemoDaysService } from '../demo-days/demo-days.service';
import { DemoDayParticipantsService } from '../demo-days/demo-day-participants.service';
import { NotificationServiceClient } from '../notifications/notification-service.client';
import { DemoDayStatus } from '@prisma/client';
import {
  CreateDemoDayDto,
  UpdateDemoDayDto,
  UpdateBrandingDto,
  AddParticipantDto,
  AddParticipantsBulkDto,
  GetParticipantsQueryDto,
  UpdateParticipantDto,
  ResponseDemoDayDto,
  ResponseParticipantDto,
  ResponseBulkParticipantsDto,
  ResponseParticipantsListDto,
  AddDashboardWhitelistMemberDto,
  DashboardWhitelistMemberDto,
} from 'libs/contracts/src/schema/admin-demo-day';
import { NoCache } from '../decorators/no-cache.decorator';
import { QueryCache } from '../decorators/query-cache.decorator';
import { RequirePermissions } from '../rbac/rbac.decorator';
import { RBAC_PERMISSION_CODES } from '../rbac/rbac.constants';
import { RbacGuard } from '../rbac/rbac.guard';
import { UserTokenCheckGuard } from '../guards/user-token-check.guard';
import { ADMIN_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';

@ApiTags('Admin Demo Days')
@Controller('v1/admin/demo-days')
export class AdminDemoDaysController {
  constructor(
    private readonly demoDaysService: DemoDaysService,
    private readonly demoDayParticipantsService: DemoDayParticipantsService,
    private readonly notificationServiceClient: NotificationServiceClient
  ) {}

  private adminJwt(req: Record<string, any>): { memberUid?: string; uid?: string } | undefined {
    return req?.user ? { memberUid: req.user.memberUid, uid: req.user.uid } : undefined;
  }

  private jwtPermissionCodes(req: Record<string, any>): string[] {
    return req.user?.effectivePermissionCodes ?? req.user?.permissions ?? req.user?.roles ?? [];
  }

  @Get('report-link')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions({
    anyOf: [
      RBAC_PERMISSION_CODES.DEMO_DAY_REPORT_LINK_READ,
      RBAC_PERMISSION_CODES.DEMO_DAY_STATS_READ,
      ADMIN_PERMISSIONS.DIRECTORY_FULL,
    ],
  })
  @NoCache()
  async getDemoDayReportLink(@Req() req): Promise<{ url: string }> {
    return this.demoDaysService.getDemoDayReportLink();
  }

  @Get('subscribers')
  @UseGuards(DemoDayAdminAuthGuard)
  @NoCache()
  async getDemoDaySubscribers() {
    const [subscribers, notificationSettings] = await Promise.all([
      this.notificationServiceClient.listEventSubscribers({ eventType: 'DEMO_DAY' }),
      this.notificationServiceClient.getAllNotificationSettings(),
    ]);

    const disabledMemberIds = new Set(
      notificationSettings
        .filter((setting: any) => setting.memberId && setting.demoDaySubscriptionEnabled === false)
        .map((setting: any) => setting.memberId)
    );

    return subscribers.filter((subscriber: any) => {
      const memberId = subscriber.memberId || subscriber.memberUid;
      if (!memberId) {
        return true;
      }
      return !disabledMemberIds.has(memberId);
    });
  }

  @Post()
  @UseGuards(DemoDayAdminAuthGuard)
  @UsePipes(ZodValidationPipe)
  @QueryCache()
  @CacheTTL(120) // 2 minutes
  async createDemoDay(@Req() req, @Body() body: CreateDemoDayDto): Promise<ResponseDemoDayDto> {
    return this.demoDaysService.createDemoDay(
      {
        startDate: new Date(body.startDate),
        endDate: new Date(body.endDate),
        title: body.title,
        slugURL: body.slugURL,
        description: body.description,
        shortDescription: body.shortDescription,
        approximateStartDate: body.approximateStartDate,
        supportEmail: body.supportEmail,
        host: body.host,
        status: body.status.toUpperCase() as DemoDayStatus,
      },
      req.userEmail,
      this.adminJwt(req)
    );
  }

  @Get()
  @UseGuards(DemoDayReadAuthGuard)
  @NoCache()
  async getAllDemoDays(@Req() req): Promise<ResponseDemoDayDto[]> {
    // req.user contains the JWT payload with roles and memberUid
    const permissionCodes: string[] =
      req.user?.effectivePermissionCodes ?? req.user?.permissions ?? req.user?.roles ?? [];
    const memberUid: string | undefined = req.user?.memberUid ?? req.user?.uid;
    return this.demoDaysService.getAllDemoDaysForAdmin(permissionCodes, memberUid);
  }

  // This endpoint uses slugURL for browser-friendly URLs (e.g., /demo-days/crypto-day)
  @Get(':slugURL')
  @UseGuards(DemoDayReadAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async getDemoDayDetails(@Req() req, @Param('slugURL') slugURL: string): Promise<ResponseDemoDayDto> {
    const permissionCodes = this.jwtPermissionCodes(req);
    return this.demoDaysService.getDemoDayBySlugURLForAdminRead(
      slugURL,
      permissionCodes,
      req.userEmail,
      this.adminJwt(req)
    );
  }

  @Post(':slugURL/preview-notification')
  @UseGuards(DemoDayAdminAuthGuard)
  @NoCache()
  async previewNotification(
    @Req() req,
    @Param('slugURL') slugURL: string,
    @Body() body: { status: string; notificationsEnabled: boolean }
  ): Promise<{ willSend: boolean; title?: string; description?: string; reason?: string }> {
    return this.demoDaysService.previewStatusNotification(
      slugURL,
      body.status?.toUpperCase() as DemoDayStatus,
      body.notificationsEnabled,
      req.userEmail,
      this.adminJwt(req)
    );
  }

  @Patch(':uid')
  @UseGuards(DemoDayAdminAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async updateDemoDay(
    @Req() req,
    @Param('uid') uid: string,
    @Body() body: UpdateDemoDayDto
  ): Promise<ResponseDemoDayDto> {
    return this.demoDaysService.updateDemoDay(
      uid,
      {
        startDate: body.startDate ? new Date(body.startDate) : undefined,
        endDate: body.endDate ? new Date(body.endDate) : undefined,
        title: body.title,
        slugURL: body.slugURL,
        description: body.description,
        shortDescription: body.shortDescription,
        approximateStartDate: body.approximateStartDate,
        supportEmail: body.supportEmail,
        status: body.status?.toUpperCase() as DemoDayStatus,
        host: body.host,
        notificationsEnabled: body.notificationsEnabled,
        notifyBeforeStartHours: body.notifyBeforeStartHours,
        notifyBeforeEndHours: body.notifyBeforeEndHours,
        dashboardEnabled: body.dashboardEnabled,
        logoUid: body.logoUid,
        programFieldEnabled: body.programFieldEnabled,
        programFieldOptions: body.programFieldOptions,
        stageTagEnabled: body.stageTagEnabled,
      },
      req.userEmail,
      this.adminJwt(req)
    );
  }

  @Patch(':uid/branding')
  @UseGuards(DemoDayAdminAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async updateBranding(
    @Req() req,
    @Param('uid') uid: string,
    @Body() body: UpdateBrandingDto
  ): Promise<ResponseDemoDayDto> {
    return this.demoDaysService.updateDemoDay(
      uid,
      {
        logoUid: body.logoUid,
        headerImageUid: body.headerImageUid,
        primaryColor: body.primaryColor,
        landingLogosEnabled: body.landingLogosEnabled,
      },
      req.userEmail,
      this.adminJwt(req)
    );
  }

  @Post(':uid/participants')
  @UseGuards(DemoDayAdminAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async addParticipant(
    @Req() req,
    @Param('uid') demoDayUid: string,
    @Body() body: AddParticipantDto
  ): Promise<ResponseParticipantDto> {
    return this.demoDayParticipantsService.addParticipant(
      demoDayUid,
      {
        memberUid: body.memberUid,
        email: body.email,
        name: body.name,
        type: body.type.toUpperCase() as 'INVESTOR' | 'FOUNDER',
      },
      req.userEmail,
      this.adminJwt(req)
    );
  }

  @Post(':uid/participants-bulk')
  @UseGuards(DemoDayAdminAuthGuard)
  @UsePipes(ZodValidationPipe)
  async addInvestorParticipantsBulk(
    @Req() req,
    @Param('uid') demoDayUid: string,
    @Body() body: AddParticipantsBulkDto
  ): Promise<ResponseBulkParticipantsDto> {
    return this.demoDayParticipantsService.addInvestorParticipantsBulk(
      demoDayUid,
      {
        participants: body.participants,
      },
      req.userEmail,
      this.adminJwt(req)
    );
  }

  @Get(':uid/participants')
  @UseGuards(DemoDayReadAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async getParticipants(
    @Req() req,
    @Param('uid') demoDayUid: string,
    @Query() query: GetParticipantsQueryDto
  ): Promise<ResponseParticipantsListDto> {
    return this.demoDayParticipantsService.getParticipants(
      demoDayUid,
      {
        page: query.page,
        limit: query.limit,
        status: query.status,
        type: query.type,
        search: query.search,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
      },
      req.userEmail,
      this.adminJwt(req),
      this.jwtPermissionCodes(req)
    );
  }

  @Patch(':demoDayUid/participants/:participantUid')
  @UseGuards(DemoDayAdminAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async updateParticipant(
    @Req() req,
    @Param('demoDayUid') demoDayUid: string,
    @Param('participantUid') participantUid: string,
    @Body() body: UpdateParticipantDto
  ): Promise<ResponseParticipantDto> {
    return this.demoDayParticipantsService.updateParticipant(
      demoDayUid,
      participantUid,
      {
        status: body.status?.toUpperCase() as 'INVITED' | 'ENABLED' | 'DISABLED',
        teamUid: body.teamUid,
        type: body.type?.toUpperCase() as 'INVESTOR' | 'FOUNDER',
        hasEarlyAccess: body.hasEarlyAccess,
        isDemoDayAdmin: body.isDemoDayAdmin,
        isDemoDayReadOnlyAdmin: body.isDemoDayReadOnlyAdmin,
      },
      req.userEmail,
      this.adminJwt(req)
    );
  }

  // Dashboard Whitelist Endpoints

  @Get(':uid/dashboard-whitelist')
  @UseGuards(DemoDayAdminAuthGuard)
  @NoCache()
  async getDashboardWhitelist(@Req() req, @Param('uid') uid: string): Promise<DashboardWhitelistMemberDto[]> {
    return this.demoDaysService.getDashboardWhitelist(uid, req.userEmail, this.adminJwt(req));
  }

  @Post(':uid/dashboard-whitelist')
  @UseGuards(DemoDayAdminAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async addToDashboardWhitelist(
    @Req() req,
    @Param('uid') uid: string,
    @Body() body: AddDashboardWhitelistMemberDto
  ): Promise<{ success: boolean }> {
    return this.demoDaysService.addToDashboardWhitelist(uid, body.memberUid, req.userEmail, this.adminJwt(req));
  }

  @Delete(':uid/dashboard-whitelist/:memberUid')
  @UseGuards(DemoDayAdminAuthGuard)
  @NoCache()
  async removeFromDashboardWhitelist(
    @Req() req,
    @Param('uid') uid: string,
    @Param('memberUid') memberUid: string
  ): Promise<{ success: boolean }> {
    return this.demoDaysService.removeFromDashboardWhitelist(uid, memberUid, req.userEmail, this.adminJwt(req));
  }
}
