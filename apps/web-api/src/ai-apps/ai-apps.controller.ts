import {
  BadRequestException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Patch,
  Put,
  Body,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AiAppFeedbackStatus } from '@prisma/client';
import { ApiTags, ApiConsumes, ApiQuery } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { Request, Response } from 'express';
import { NoCache } from '../decorators/no-cache.decorator';
import { SkipEmptyStringToNull } from '../decorators/skip-empty-string-to-null.decorator';
import { OptionalUserTokenCheckGuard, UserTokenCheckGuard } from '../guards/user-token-check.guard';
import { validateUserAccessToken } from '../guards/user-access-token-validate.guard';
import { extractTokenFromRequest } from '../utils/auth';
import { RequirePermissions } from '../rbac/rbac.decorator';
import { RbacGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { AI_APPS_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { AiAppsService } from './ai-apps.service';
import { AgentFeedbackDeniedInterceptor } from './agent-feedback-denied.interceptor';
import { AiAppsAccessService } from './ai-apps-access.service';
import { AiAppsAudienceService } from './ai-apps-audience.service';
import { AiAppsConnectService } from './ai-apps-connect.service';
import { AiAppsSessionService, isAiAppSessionToken, isTestingSessionToken } from './ai-apps-session.service';
import { AiAppsStarterKitService } from './ai-apps-starter-kit.service';
import { AiAppTokenGuard } from './guards/ai-app-token.guard';
import { AiAppMemberContextGuard } from './guards/ai-app-member-context.guard';
import { AiAppMeRbacGuard } from './guards/ai-app-me-rbac.guard';
import { AiAppReadOrAudienceGuard } from './guards/ai-app-read-or-audience.guard';
import { DeployAppDto } from './dto/deploy-app.dto';
import { RegisterDraftDto } from './dto/register-draft.dto';
import { CreateAiAppDeployKeyDto, DeployDraftDto } from './dto/deploy-draft.dto';
import { StartConnectDto } from './dto/start-connect.dto';
import {
  AppSessionRequestDto,
  RedeemAppSessionCodeDto,
  RefreshAuthGatesDto,
  RollbackAuthGateDto,
} from './dto/app-session.dto';
import { AiAppsAuthGateService } from './ai-apps-auth-gate.service';
import { PollConnectDto } from './dto/poll-connect.dto';
import { ApproveConnectDto } from './dto/approve-connect.dto';
import { SubmitFeedbackDto } from './dto/submit-feedback.dto';
import { CreateFeedbackCommentDto, EditFeedbackCommentDto, EditFeedbackNoteDto } from './dto/feedback-comment.dto';
import { AgentUpdateFeedbackStatusDto, UpdateFeedbackStatusDto } from './dto/update-feedback-status.dto';
import { UpdateAppMetadataDto } from './dto/update-app-metadata.dto';
import { TrackEventDto } from './dto/track-event.dto';
import {
  AiAppAccessCandidatesQueryDto,
  AiAppAccessCheckQueryDto,
  AddAiAppAdminDto,
  AddAiAppOwnerDto,
  UpdateAiAppAccessDto,
  UpdateAiAppPublicPathsDto,
} from './dto/ai-app-access.dto';
import { AiAppAudienceMembersQueryDto, UpdateAiAppAudienceListsDto } from './dto/ai-app-audience.dto';
import {
  AI_APP_SESSION_HEADER,
  AI_APPS_LOG_DEPLOYMENT_ID_PATTERN,
  AI_APPS_MAX_PRD_BYTES,
  AI_APPS_MAX_ZIP_BYTES,
  AI_APPS_SIDECAR_THROTTLE_LIMIT,
  AI_APPS_SIDECAR_THROTTLE_TTL_SECONDS,
  AI_APPS_STARTER_KIT_VERSION,
  AI_APPS_STARTER_KIT_WHATS_NEW,
} from './ai-apps.constants';
import { AI_APPS_MAX_TAGS_PER_APP, AI_APPS_TAGS } from './ai-apps-tags';

const READ = { anyOf: [AI_APPS_PERMISSIONS.READ, AI_APPS_PERMISSIONS.WRITE] };

/** Member-context body for a testing user: the real shape, plus `testing: true`. Real members omit the flag. */
export function testingUserMemberContext(user: { uid: string; name: string }) {
  return {
    testing: true as const,
    member: {
      uid: user.uid,
      name: user.name,
      image: null,
      location: null,
      skills: [] as string[],
      teams: [] as { uid: string; name: string; role: string | null; mainTeam: boolean; teamLead: boolean }[],
      roles: [] as { uid: string | null; code: string; name: string; description: string | null }[],
      permissions: [] as string[],
      permissionItems: [] as { uid: string | null; code: string; description: string | null }[],
    },
  };
}
const WRITE = { anyOf: [AI_APPS_PERMISSIONS.WRITE] };

@ApiTags('AI Apps')
@Controller('v1/ai-apps')
export class AiAppsController {
  constructor(
    private readonly aiAppsService: AiAppsService,
    private readonly connectService: AiAppsConnectService,
    private readonly starterKitService: AiAppsStarterKitService,
    private readonly rbacService: RbacService,
    private readonly accessService: AiAppsAccessService,
    private readonly sessionService: AiAppsSessionService,
    private readonly authGateService: AiAppsAuthGateService,
    @Optional() private readonly audienceService?: AiAppsAudienceService
  ) {}

  /**
   * Start a connect session (called by the headless AI agent, no auth). Returns
   * the LabOS connect URL + confirmation code to show the member, and the
   * `pollToken` the agent uses to collect its deploy token once approved.
   */
  @NoCache()
  @Post('connect')
  @UsePipes(ZodValidationPipe)
  async startConnect(@Body() body: StartConnectDto) {
    return this.connectService.startSession(body.clientName);
  }

  /**
   * Poll a connect session (agent, authenticated by the `pollToken`). Returns
   * the issued deploy token once the member has approved. Declared before
   * `connect/:uid` so the literal path wins.
   */
  @NoCache()
  @Post('connect/poll')
  @UsePipes(ZodValidationPipe)
  async pollConnect(@Body() body: PollConnectDto) {
    return this.connectService.poll(body.pollToken);
  }

  /**
   * Connect-session display info for the LabOS connect page. Public: the page loads it before sign-in
   * and returns no secrets. Approve below still needs a member JWT.
   */
  @NoCache()
  @Get('connect/:uid')
  @UseGuards(OptionalUserTokenCheckGuard)
  async getConnectSession(@Param('uid') uid: string) {
    return this.connectService.getSessionForDisplay(uid);
  }

  /**
   * Approve a connect session from the LabOS connect page. Requires a logged-in
   * member; the `ai_apps.write` check (and the success/denied audit) happens in
   * the service so both outcomes are recorded.
   */
  @NoCache()
  @Post('connect/:uid/approve')
  @UseGuards(UserTokenCheckGuard)
  @UsePipes(ZodValidationPipe)
  async approveConnectSession(@Param('uid') uid: string, @Body() body: ApproveConnectDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.connectService.approve(uid, memberUid, body.userCode);
  }

  /**
   * One-time code for the app-session sign-in round trip (LabOS authorize route, member JWT). Returns the code and
   * the app target's origin to send the member back to; the origin comes from appId + target, never from input.
   */
  @NoCache()
  @Post('sessions/code')
  @UseGuards(UserTokenCheckGuard, AiAppReadOrAudienceGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async issueAppSessionCode(@Body() body: AppSessionRequestDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.sessionService.issueCode(memberUid, body.appId, body.target);
  }

  /** Redeems a sign-in code for an app session (auth gate; no user auth, the code is the credential). */
  @NoCache()
  // Called by every app's auth gate from the cluster's shared egress IPs, like access-check.
  @Throttle(AI_APPS_SIDECAR_THROTTLE_LIMIT, AI_APPS_SIDECAR_THROTTLE_TTL_SECONDS)
  @Post('sessions/redeem')
  @UsePipes(ZodValidationPipe)
  async redeemAppSessionCode(@Body() body: RedeemAppSessionCodeDto) {
    return this.sessionService.redeemCode(body.code, body.appId, body.target);
  }

  /**
   * App session for a member the auth gate already let in with their LabOS token (member JWT). This is the gate's
   * silent path while LabOS still shares its token with app hosts.
   */
  @NoCache()
  // Called by every app's auth gate from the cluster's shared egress IPs, like access-check.
  @Throttle(AI_APPS_SIDECAR_THROTTLE_LIMIT, AI_APPS_SIDECAR_THROTTLE_TTL_SECONDS)
  @Post('sessions/exchange-token')
  @UseGuards(UserTokenCheckGuard, AiAppReadOrAudienceGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async exchangeAppSessionToken(@Body() body: AppSessionRequestDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.sessionService.exchangeToken(memberUid, body.appId);
  }

  /** LabOS sign-out: ends every app session of the member (member JWT). */
  @NoCache()
  @Post('sessions/revoke')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserTokenCheckGuard)
  async revokeAppSessions(@Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return { revoked: await this.sessionService.revokeAllForMember(memberUid) };
  }

  /** Fleet auth-gate state for the silent migration (directory admin). Declared before `:uid` routes. */
  @NoCache()
  @Get('admin/auth-gate')
  @UseGuards(UserTokenCheckGuard)
  async listAuthGates(@Req() req: any) {
    await this.assertDirectoryAdmin(req);
    return { targets: await this.authGateService.listFleet() };
  }

  /**
   * Refreshes the auth gate of eligible app targets, one at a time, verifying each and rolling it back on any
   * mismatch (directory admin). Owners see nothing: no status, event or notification changes.
   */
  @NoCache()
  @Post('admin/auth-gate/refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserTokenCheckGuard)
  @UsePipes(ZodValidationPipe)
  async refreshAuthGates(@Body() body: RefreshAuthGatesDto, @Req() req: any) {
    await this.assertDirectoryAdmin(req);
    return { outcomes: await this.authGateService.refreshBatch(body) };
  }

  /** Rolls one app target back to its revision before the last gate refresh (directory admin). */
  @NoCache()
  @Post('admin/auth-gate/:uid/rollback')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserTokenCheckGuard)
  @UsePipes(ZodValidationPipe)
  async rollbackAuthGate(@Param('uid') uid: string, @Body() body: RollbackAuthGateDto, @Req() req: any) {
    await this.assertDirectoryAdmin(req);
    return this.authGateService.rollbackOne(uid, body.target);
  }

  /**
   * Dashboard list of all AI Apps with their deploy status. The requester is
   * resolved (like the detail route) so failure details (`notes`,
   * `deployment.failureReason`/`failureStream`) can be included only on apps
   * the requester manages — everyone else gets `deployment.serving` alone.
   */
  /**
   * Controlled tag vocabulary (slug, label, description) + the per-app cap.
   * Public: read by the LabOS UI and by member agents holding only a deploy
   * token. Declared before `:uid` so the literal path wins.
   */
  @Get('tags')
  listTags() {
    return { tags: AI_APPS_TAGS, maxPerApp: AI_APPS_MAX_TAGS_PER_APP };
  }

  @NoCache()
  @Get()
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listApps(@Req() req: any) {
    const memberUid = await this.resolveMemberUid(req).catch(() => undefined);
    return this.aiAppsService.listApps(memberUid);
  }

  /**
   * Event log (audit feed): kit downloads + deploy attempts/outcomes, newest
   * first. Optionally scope to one app with `?appUid=`. Declared before `:uid`
   * so the literal path wins over the param route.
   */
  @NoCache()
  @Get('events')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listEvents(@Req() req: any, @Query('appUid') appUid?: string, @Query('limit') limit?: string) {
    const memberUid = await this.resolveMemberUid(req).catch(() => undefined);
    if (appUid) {
      await this.aiAppsService.getApp(appUid, memberUid); // 404 unknown, 403 private
    }
    return this.aiAppsService.listEvents(appUid, limit ? Number(limit) : undefined, memberUid);
  }

  /**
   * All reviewable feedback for the caller, newest first, tagged with `appName`.
   * Directory admins get every app; everyone else only apps they created.
   * Declared before `:uid` so the literal path wins over the param route.
   */
  @NoCache()
  @Get('feedback')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listAccessibleFeedback(@Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listAccessibleFeedback(memberUid);
  }

  /** Only the caller's own feedback and comments, on any app, newest first. Read-only. */
  @NoCache()
  @Get('feedback/mine')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listMyFeedback(@Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listMyFeedback(memberUid);
  }

  /**
   * Identity of the signed-in member ("member context"), consumed by deployed
   * AI apps for personalization. Unlike the other dashboard reads, the guard
   * here also accepts the LabOS `authToken` cookie — it is scoped to the parent
   * domain, so it rides along on same-site requests from `<appId>.<domain>` and
   * an app can simply `fetch(meEndpoint, { credentials: 'include' })`. Guests
   * get 401 (no token), members without AI Apps access get 403. An app's server
   * names itself with `?appId=`; an app session minted for another app then
   * gets 401, with or without `Origin`. Declared before `:uid` so the literal
   * path wins.
   */
  @NoCache()
  @Throttle(AI_APPS_SIDECAR_THROTTLE_LIMIT, AI_APPS_SIDECAR_THROTTLE_TTL_SECONDS)
  @ApiQuery({
    name: 'appId',
    required: false,
    description: 'The calling app. An app session minted for a different app is refused with 401.',
  })
  @Get('me')
  @UseGuards(AiAppMemberContextGuard, AiAppMeRbacGuard)
  @RequirePermissions(READ)
  async getMemberContext(@Req() req: any) {
    if (req.aiAppTestingUser) {
      return testingUserMemberContext(req.aiAppTestingUser);
    }
    const memberUid = await this.resolveMemberUid(req);
    const context = await this.aiAppsService.getMemberContext(memberUid);
    if (!req.aiAppAgent) {
      return context;
    }
    return { isAgent: true as const, agentAccess: req.aiAppAgent.agentAccess, ...context };
  }

  /**
   * Custom event ingestion from a deployed AI App (button clicks, feature
   * usage), forwarded to the Directory PostHog project. No auth required —
   * guest usage counts too, and the short-lived deploy token is never
   * involved here. Always responds 204, including every drop path (unknown
   * origin, no usable identity, oversized payload, batch limit) — a scripted
   * caller gets no signal about which check it hit. Declared before `:uid` so
   * the literal path wins.
   */
  @NoCache()
  @Post('track')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UsePipes(ZodValidationPipe)
  async trackEvent(@Body() body: TrackEventDto, @Req() req: Request) {
    const token = extractTokenFromRequest(req);
    // An app session token attributes the event to its member only when it is live for the app it came from.
    const session = isAiAppSessionToken(token)
      ? await this.sessionService.authenticateAppRequest(token as string, req.headers.origin)
      : null;
    await this.aiAppsService.trackAppEvent({
      origin: req.headers.origin,
      token: isAiAppSessionToken(token) ? undefined : token,
      sessionMemberUid: session?.memberUid,
      testingAppId: session?.testing ? session.appId : undefined,
      anonId: body.anonId,
      event: body.event,
      properties: body.properties as Record<string, unknown> | undefined,
      events: body.events as Array<{ event?: string; properties?: Record<string, unknown> }> | undefined,
    });
  }

  /**
   * Per-app access decision for a deployed app's auth sidecar, asked on every
   * gated request to `https://<appId>.<domain>`. A `path` matching one of the
   * app's public patterns is served to anyone — 200 `reason: 'public'` before
   * any token is read, so a missing or stale session never blocks it.
   * Otherwise the session is required: 200 = serve; 401 = not signed in; 403 =
   * missing the PL Infra permission (`reason: 'permission'`) or a private app
   * the member may not open (`reason: 'private'`). Accepts the Bearer header
   * or the LabOS `authToken` cookie, like `/me`, or the auth gate's app session in
   * `X-AI-App-Session` (valid only for its own appId; same permission and access
   * rule as a LabOS token). Declared before `:uid` so the literal path wins.
   */
  @NoCache()
  @Throttle(AI_APPS_SIDECAR_THROTTLE_LIMIT, AI_APPS_SIDECAR_THROTTLE_TTL_SECONDS)
  @Get('access-check')
  @UsePipes(ZodValidationPipe)
  async checkAccess(@Query() query: AiAppAccessCheckQueryDto, @Req() req: any) {
    const app = await this.accessService.findAppForAccessCheck(query.appId);
    if (this.accessService.isPublicPath(app, query.path)) {
      return { allowed: true, reason: 'public' };
    }
    const appSession = req.headers?.[AI_APP_SESSION_HEADER];
    if (typeof appSession === 'string' && appSession) {
      // A testing session's first-use claim matches lastUsedAt to createdAt, so don't slide it before that.
      const session = await this.sessionService.validate(
        query.appId,
        appSession,
        isTestingSessionToken(appSession) ? { touch: false } : undefined
      );
      if (!session) {
        if (await this.sessionService.isLiveTestingSessionForOtherApp(appSession, query.appId)) {
          throw new ForbiddenException({ allowed: false, reason: 'private' });
        }
        throw new UnauthorizedException('Invalid or expired app session');
      }
      return this.accessService.checkAccess(
        session.memberUid,
        query.appId,
        query.method,
        { app },
        query.target ?? 'prod',
        session.testing && session.sessionUid && session.createdAt
          ? { sessionUid: session.sessionUid, createdAt: session.createdAt }
          : undefined
      );
    }
    await validateUserAccessToken(req);
    const memberUid = await this.resolveMemberUid(req);
    return this.accessService.checkAccess(memberUid, query.appId, query.method, { app }, query.target ?? 'prod');
  }

  /**
   * Apps published to the signed-in member (LAB-3200): what LabOS lists under More for a member in an app's
   * audience. Needs no AI Apps permission and never returns the catalog. Declared before `:uid` so the literal
   * path wins.
   */
  @NoCache()
  @Get('published')
  @UseGuards(UserTokenCheckGuard)
  async listPublishedApps(@Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return { apps: await this.accessService.listPublishedApps(memberUid) };
  }

  /** Single AI App detail (includes `canManage` for the requesting member). */
  @NoCache()
  @Get(':uid')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getApp(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req).catch(() => undefined);
    return this.aiAppsService.getApp(uid, memberUid);
  }

  /**
   * Edit app metadata without redeploying.
   * Accepts either application/json or multipart/form-data. For multipart,
   * `file` may contain a Markdown/HTML PRD while name/description remain optional.
   */
  @NoCache()
  @Patch(':uid')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: AI_APPS_MAX_PRD_BYTES } }))
  @UsePipes(ZodValidationPipe)
  async updateAppMetadata(
    @Param('uid') uid: string,
    @Body() body: UpdateAppMetadataDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: any
  ) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.updateMetadataWithOptionalPrdFile(memberUid, uid, body, file);
  }

  /**
   * Build logs for the agent (deploy-token auth, owner-only): the CloudWatch
   * output of the app's image build (Kaniko), proxied from the sandbox runner.
   * Supports `limit`, `sinceMinutes` (time window), `nextToken` (pagination)
   * and `deploymentId` (narrow to one deployment — by default every deployment
   * that logged inside the window is returned, so a redeploy never hides the
   * previous pods' output).
   */
  @NoCache()
  @Get(':uid/logs/build')
  @UseGuards(AiAppTokenGuard)
  async getBuildLogs(
    @Param('uid') uid: string,
    @Req() req: any,
    @Query('limit') limit?: string,
    @Query('sinceMinutes') sinceMinutes?: string,
    @Query('nextToken') nextToken?: string,
    @Query('deploymentId') deploymentId?: string,
    @Query('environment') environment?: string
  ) {
    return this.aiAppsService.getAgentLogs(
      req.aiAppMemberUid,
      uid,
      'build',
      {
        limit: this.parsePositiveInt('limit', limit),
        sinceMinutes: this.parsePositiveInt('sinceMinutes', sinceMinutes),
        nextToken,
        deploymentId: this.parseDeploymentId(deploymentId),
        ...this.optionalEnvironment(environment),
      },
      req.aiAppKeyScope
    );
  }

  /**
   * Runtime logs for the agent (deploy-token auth, owner-only): the CloudWatch
   * output of the running app pod (stdout + stderr), proxied from the sandbox
   * runner. Same query parameters as the build logs.
   */
  @NoCache()
  @Get(':uid/logs/runtime')
  @UseGuards(AiAppTokenGuard)
  async getRuntimeLogs(
    @Param('uid') uid: string,
    @Req() req: any,
    @Query('limit') limit?: string,
    @Query('sinceMinutes') sinceMinutes?: string,
    @Query('nextToken') nextToken?: string,
    @Query('deploymentId') deploymentId?: string,
    @Query('environment') environment?: string
  ) {
    return this.aiAppsService.getAgentLogs(
      req.aiAppMemberUid,
      uid,
      'runtime',
      {
        limit: this.parsePositiveInt('limit', limit),
        sinceMinutes: this.parsePositiveInt('sinceMinutes', sinceMinutes),
        nextToken,
        deploymentId: this.parseDeploymentId(deploymentId),
        ...this.optionalEnvironment(environment),
      },
      req.aiAppKeyScope
    );
  }

  /**
   * Status of one deployment for the agent (deploy-token auth, owner-only):
   * `status`/`phase`/`notes`/`failureStream` of the attempt, `stale: true` when
   * a newer deploy replaced it. `:deploymentId` may be `latest`. The deploy
   * endpoints answer 202 with this URL as `statusEndpoint`.
   */
  @NoCache()
  @Get(':uid/deployments/:deploymentId')
  @UseGuards(AiAppTokenGuard)
  async getDeploymentStatus(
    @Param('uid') uid: string,
    @Param('deploymentId') deploymentId: string,
    @Req() req: any,
    @Query('environment') environment?: string
  ) {
    return this.aiAppsService.getDeploymentStatus(
      req.aiAppMemberUid,
      uid,
      this.parseDeploymentId(deploymentId) as string,
      this.parseTargetEnvironment(environment),
      req.aiAppKeyScope
    );
  }

  /**
   * Build logs for a signed-in member from the LabOS dashboard (member JWT +
   * `ai_apps.read`), gated to the app's creator OR a directory admin — so an
   * admin can debug any app's logs without a deploy token.
   *
   * `order=desc` returns a newest-first view (assembled server-side — the
   * runner only pages forward) with an allowlisted `{events, nextToken}` body
   * whose nextToken walks EARLIER into history. Without it, same query params
   * and verbatim runner envelope as the agent route.
   */
  @NoCache()
  @Get(':uid/build-logs')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getMemberBuildLogs(
    @Param('uid') uid: string,
    @Req() req: any,
    @Query('limit') limit?: string,
    @Query('sinceMinutes') sinceMinutes?: string,
    @Query('nextToken') nextToken?: string,
    @Query('deploymentId') deploymentId?: string,
    @Query('order') order?: string,
    @Query('environment') environment?: string
  ) {
    const memberUid = await this.resolveMemberUid(req);
    const query = {
      limit: this.parsePositiveInt('limit', limit),
      sinceMinutes: this.parsePositiveInt('sinceMinutes', sinceMinutes),
      nextToken,
      deploymentId: this.parseDeploymentId(deploymentId),
      ...this.optionalEnvironment(environment),
    };
    return this.parseLogOrder(order) === 'desc'
      ? this.aiAppsService.getMemberLogsDesc(memberUid, uid, 'build', query)
      : this.aiAppsService.getMemberLogs(memberUid, uid, 'build', query);
  }

  /**
   * Runtime logs for a signed-in member from the LabOS dashboard (member JWT +
   * `ai_apps.read`), gated to the app's creator OR a directory admin. Same
   * `order=desc` behavior as the build route.
   */
  @NoCache()
  @Get(':uid/runtime-logs')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getMemberRuntimeLogs(
    @Param('uid') uid: string,
    @Req() req: any,
    @Query('limit') limit?: string,
    @Query('sinceMinutes') sinceMinutes?: string,
    @Query('nextToken') nextToken?: string,
    @Query('deploymentId') deploymentId?: string,
    @Query('order') order?: string,
    @Query('environment') environment?: string
  ) {
    const memberUid = await this.resolveMemberUid(req);
    const query = {
      limit: this.parsePositiveInt('limit', limit),
      sinceMinutes: this.parsePositiveInt('sinceMinutes', sinceMinutes),
      nextToken,
      deploymentId: this.parseDeploymentId(deploymentId),
      ...this.optionalEnvironment(environment),
    };
    return this.parseLogOrder(order) === 'desc'
      ? this.aiAppsService.getMemberLogsDesc(memberUid, uid, 'runtime', query)
      : this.aiAppsService.getMemberLogs(memberUid, uid, 'runtime', query);
  }

  /** 'asc' (default) = verbatim runner passthrough; 'desc' = server-assembled newest-first view. */
  private parseLogOrder(order: string | undefined): 'asc' | 'desc' {
    if (order === undefined || order === 'asc') return 'asc';
    if (order === 'desc') return 'desc';
    throw new BadRequestException(`order must be 'asc' or 'desc', got: ${order}`);
  }

  /** Same metadata edit path for a connected member agent. */
  @NoCache()
  @Patch(':uid/agent')
  @UseGuards(AiAppTokenGuard)
  @UsePipes(ZodValidationPipe)
  async updateAppMetadataFromAgent(@Param('uid') uid: string, @Body() body: UpdateAppMetadataDto, @Req() req: any) {
    return this.aiAppsService.updateMetadata(req.aiAppMemberUid, uid, body, true, req.aiAppKeyScope);
  }

  /**
   * All feedback for the app, newest first, for the agent (deploy-token or
   * deployment-key auth, owner-only). Optional `status` narrows to one status.
   */
  @NoCache()
  @Get(':uid/agent/feedback')
  @UseGuards(AiAppTokenGuard)
  @UseInterceptors(AgentFeedbackDeniedInterceptor)
  async listAgentFeedback(@Param('uid') uid: string, @Req() req: any, @Query('status') status?: string) {
    return this.aiAppsService.listAgentFeedback(
      req.aiAppMemberUid,
      uid,
      this.parseFeedbackStatus(status),
      req.aiAppKeyScope
    );
  }

  /** Agent marks one feedback row VIEWED or IMPLEMENTED (NEW stays member-only). */
  @NoCache()
  @Patch(':uid/agent/feedback/:feedbackUid')
  @UseGuards(AiAppTokenGuard)
  @UseInterceptors(AgentFeedbackDeniedInterceptor)
  @UsePipes(ZodValidationPipe)
  async updateAgentFeedbackStatus(
    @Param('uid') uid: string,
    @Param('feedbackUid') feedbackUid: string,
    @Body() body: AgentUpdateFeedbackStatusDto,
    @Req() req: any
  ) {
    return this.aiAppsService.updateAgentFeedbackStatus(
      req.aiAppMemberUid,
      uid,
      feedbackUid,
      body.status,
      req.aiAppKeyScope,
      body.note
    );
  }

  /** Upload a Markdown or HTML PRD file from the dashboard without redeploying. */
  @NoCache()
  @Post(':uid/prd')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: AI_APPS_MAX_PRD_BYTES } }))
  async uploadAppPrd(@Param('uid') uid: string, @UploadedFile() file: Express.Multer.File, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.uploadPrd(memberUid, uid, file);
  }

  /**
   * Liveness probe for the LabOS detail page: one server-side reachability
   * check of the app's public URL (a gateway timeout counts as down). The page
   * polls this while a deploy settles so the iframe never shows a raw 504.
   */
  @NoCache()
  @Get(':uid/live')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async checkAppLive(@Param('uid') uid: string, @Req() req: any, @Query('environment') environment?: string) {
    const memberUid = await this.resolveMemberUid(req).catch(() => undefined);
    return this.aiAppsService.checkAppLive(uid, memberUid, this.parseTargetEnvironment(environment) ?? 'prod');
  }

  /**
   * Record a Directory iframe load for tile signals (all-time views + WAU).
   * Any member with AI Apps access may POST; the creator's own views are
   * excluded from `viewCount` (still stamped for WAU).
   */
  @NoCache()
  @Post(':uid/views')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async recordView(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    await this.aiAppsService.recordView(memberUid, uid);
  }

  /** Access mode + whitelist of one app. Creator or directory admin only (checked in the service). */
  @NoCache()
  @Get(':uid/access')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getAccess(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.accessService.getAccess(memberUid, uid);
  }

  /**
   * Replace the app's access mode and whole whitelist. Creator or directory
   * admin only; 400 names any uid that isn't a member with AI Apps access.
   */
  @NoCache()
  @Put(':uid/access')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async updateAccess(@Param('uid') uid: string, @Body() body: UpdateAiAppAccessDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.accessService.updateAccess(memberUid, uid, body);
  }

  /** Public path patterns of one app (served without LabOS auth). Creator or directory admin only. */
  @NoCache()
  @Get(':uid/public-paths')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getPublicPaths(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.accessService.getPublicPaths(memberUid, uid);
  }

  /**
   * Replace the app's whole public path list (`[]` clears it). Takes effect on
   * the deployed URL on the next request. Creator or directory admin only; the
   * 400 message names each invalid pattern and why.
   */
  @NoCache()
  @Put(':uid/public-paths')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async updatePublicPaths(@Param('uid') uid: string, @Body() body: UpdateAiAppPublicPathsDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.accessService.updatePublicPaths(memberUid, uid, body);
  }

  /** App admins of one app. Owner or directory admin only. */
  @NoCache()
  @Get(':uid/admins')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listAdmins(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listAdmins(memberUid, uid);
  }

  @NoCache()
  @Post(':uid/admins')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async addAdmin(@Param('uid') uid: string, @Body() body: AddAiAppAdminDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.addAdmin(memberUid, uid, body.memberUid);
  }

  @NoCache()
  @Delete(':uid/admins/:memberUid')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async removeAdmin(@Param('uid') uid: string, @Param('memberUid') adminUid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.removeAdmin(memberUid, uid, adminUid);
  }

  /** Additional owners of one app. Owner or directory admin only. */
  @NoCache()
  @Post(':uid/owners')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async addOwner(@Param('uid') uid: string, @Body() body: AddAiAppOwnerDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.addOwner(memberUid, uid, body.memberUid);
  }

  @NoCache()
  @Delete(':uid/owners/:memberUid')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async removeOwner(@Param('uid') uid: string, @Param('memberUid') ownerUid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.removeOwner(memberUid, uid, ownerUid);
  }

  /** Production audience lists (policies, permissions, named members). App admin, owner, or directory admin. */
  @NoCache()
  @Get(':uid/audience/options')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async audienceOptions(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    await this.aiAppsService.requireManageableApp(memberUid, uid);
    return this.audienceService!.audienceOptions();
  }

  @NoCache()
  @Get(':uid/audience/members')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async searchAudienceMembers(
    @Param('uid') uid: string,
    @Query() query: AiAppAudienceMembersQueryDto,
    @Req() req: any
  ) {
    const memberUid = await this.resolveMemberUid(req);
    await this.aiAppsService.requireManageableApp(memberUid, uid);
    return this.audienceService!.searchApprovedMembers(query.search);
  }

  @NoCache()
  @Get(':uid/audience')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getAudience(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    const app = await this.aiAppsService.requireManageableApp(memberUid, uid);
    return this.audienceService!.getAudience(app.appId);
  }

  @NoCache()
  @Put(':uid/audience')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async updateAudience(@Param('uid') uid: string, @Body() body: UpdateAiAppAudienceListsDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    const app = await this.aiAppsService.requireManageableApp(memberUid, uid);
    return this.audienceService!.updateAudience(memberUid, app.appId, body);
  }

  /** Member name search for the whitelist picker. Creator or directory admin only. */
  @NoCache()
  @Get(':uid/access/candidates')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async searchAccessCandidates(
    @Param('uid') uid: string,
    @Query() query: AiAppAccessCandidatesQueryDto,
    @Req() req: any
  ) {
    const memberUid = await this.resolveMemberUid(req);
    return this.accessService.searchCandidates(memberUid, uid, query.search, query.environment ?? 'prod');
  }

  /** Full event/status history for a single app, newest first. */
  @NoCache()
  @Get(':uid/events')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getAppEvents(@Param('uid') uid: string, @Req() req: any, @Query('limit') limit?: string) {
    const memberUid = await this.resolveMemberUid(req).catch(() => undefined);
    await this.aiAppsService.getApp(uid, memberUid); // 404 unknown, 403 private
    return this.aiAppsService.listEvents(uid, limit ? Number(limit) : undefined);
  }

  /**
   * Submit feedback on an app from its detail page. Text may be Quill HTML.
   * Any member with AI Apps access may submit, more than once per app.
   * Empty strings are meaningful here (a pin with no note, an element with no
   * visible text), so the app-wide empty-string-to-null rewrite is skipped.
   */
  @NoCache()
  @SkipEmptyStringToNull()
  @Post(':uid/feedback')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async submitFeedback(@Param('uid') uid: string, @Body() body: SubmitFeedbackDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.submitFeedback(memberUid, uid, body.text, {
      pins: body.pins,
      context: body.context,
      kind: body.kind,
      reportKind: body.reportKind,
      priority: body.priority,
    });
  }

  /**
   * Pins on the app's feedback, for the live-app overlay. Creator and directory
   * admins only (checked in the service). Pins of IMPLEMENTED feedback are left
   * out unless `includeResolved=true`; `env` narrows to one environment.
   * (`:uid/feedback/:feedbackUid` is PATCH-only, so it cannot shadow these GETs.)
   */
  @NoCache()
  @Get(':uid/feedback/pins')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listFeedbackPins(
    @Param('uid') uid: string,
    @Req() req: any,
    @Query('includeResolved') includeResolved?: string,
    @Query('env') env?: string
  ) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listAppFeedbackPins(memberUid, uid, {
      includeResolved: includeResolved === 'true',
      env: this.parseFeedbackEnv(env),
    });
  }

  /** The requester's own pins on the app (any member who may open it). */
  @NoCache()
  @Get(':uid/feedback/pins/mine')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listMyFeedbackPins(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listMyAppFeedbackPins(memberUid, uid);
  }

  /**
   * All feedback for one app, newest first. Restricted to the app's creator and
   * directory admins (checked in the service).
   */
  @NoCache()
  @Get(':uid/feedback')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listFeedback(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listFeedback(memberUid, uid);
  }

  /**
   * Set the shared review status on one feedback row. Restricted to the app's
   * creator and directory admins (checked in the service). Any of NEW / VIEWED /
   * IMPLEMENTED is always allowed.
   */
  @NoCache()
  @Patch(':uid/feedback/:feedbackUid')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async updateFeedbackStatus(
    @Param('uid') uid: string,
    @Param('feedbackUid') feedbackUid: string,
    @Body() body: UpdateFeedbackStatusDto,
    @Req() req: any
  ) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.updateFeedbackStatus(memberUid, uid, feedbackUid, body.status);
  }

  /**
   * One feedback item's conversation, oldest first. Participants only (the
   * app's creator, directory admins, the member who left it — checked in the
   * service). Declared after the `:uid/feedback/pins` reads; the paths end in
   * different literal segments, so neither shadows the other.
   */
  @NoCache()
  @Get(':uid/feedback/:feedbackUid/comments')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listFeedbackComments(@Param('uid') uid: string, @Param('feedbackUid') feedbackUid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listFeedbackComments(memberUid, uid, feedbackUid);
  }

  /** A reply in the item's conversation; notifies the other participants. */
  @NoCache()
  @Post(':uid/feedback/:feedbackUid/comments')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async addFeedbackComment(
    @Param('uid') uid: string,
    @Param('feedbackUid') feedbackUid: string,
    @Body() body: CreateFeedbackCommentDto,
    @Req() req: any
  ) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.addFeedbackComment(memberUid, uid, feedbackUid, body.text);
  }

  /** Delete a reply: its author, or a directory admin. */
  @NoCache()
  @Delete(':uid/feedback/:feedbackUid/comments/:commentUid')
  @HttpCode(204)
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async deleteFeedbackComment(
    @Param('uid') uid: string,
    @Param('feedbackUid') feedbackUid: string,
    @Param('commentUid') commentUid: string,
    @Req() req: any
  ): Promise<void> {
    const memberUid = await this.resolveMemberUid(req);
    await this.aiAppsService.deleteFeedbackComment(memberUid, uid, feedbackUid, commentUid);
  }

  /** Edit a reply's text: its author only (checked in the service). */
  @NoCache()
  @Patch(':uid/feedback/:feedbackUid/comments/:commentUid')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async editFeedbackComment(
    @Param('uid') uid: string,
    @Param('feedbackUid') feedbackUid: string,
    @Param('commentUid') commentUid: string,
    @Body() body: EditFeedbackCommentDto,
    @Req() req: any
  ) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.editFeedbackComment(memberUid, uid, feedbackUid, commentUid, body.text);
  }

  /**
   * Edit a COMMENT's note: its author only. Distinct from the status PATCH on
   * `:uid/feedback/:feedbackUid` — different body, different permission.
   */
  @NoCache()
  @Patch(':uid/feedback/:feedbackUid/note')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  @UsePipes(ZodValidationPipe)
  async editFeedbackNote(
    @Param('uid') uid: string,
    @Param('feedbackUid') feedbackUid: string,
    @Body() body: EditFeedbackNoteDto,
    @Req() req: any
  ) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.editFeedbackNote(memberUid, uid, feedbackUid, body.note);
  }

  /** Delete an item with its pins and replies: its author, or a directory admin. */
  @NoCache()
  @Delete(':uid/feedback/:feedbackUid')
  @HttpCode(204)
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async deleteFeedbackItem(
    @Param('uid') uid: string,
    @Param('feedbackUid') feedbackUid: string,
    @Req() req: any
  ): Promise<void> {
    const memberUid = await this.resolveMemberUid(req);
    await this.aiAppsService.deleteFeedbackItem(memberUid, uid, feedbackUid);
  }

  /**
   * Live CPU/memory snapshot (no history) for one app vs its configured
   * resource limits — capacity-planning visibility for PL Infra, restricted
   * to directory admins (checked in the service).
   */
  @NoCache()
  @Get(':uid/metrics')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async getMetrics(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.getMetrics(memberUid, uid);
  }

  /**
   * Delete an app: tears it down on the sandbox runner, marks it `DELETED`, and
   * records the delete events. Requires `ai_apps.write`; only the app's creator
   * or a directory admin may delete (the service enforces it).
   */
  @NoCache()
  @Delete(':uid')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  async deleteApp(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.deleteApp(memberUid, uid);
  }

  @NoCache()
  @Delete(':uid/deployments/:environment')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  async deleteTarget(@Param('uid') uid: string, @Param('environment') environment: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    const target = this.parseTargetEnvironment(environment);
    if (!target) throw new BadRequestException('environment must be prod or preview');
    return this.aiAppsService.deleteTarget(memberUid, uid, target);
  }

  @NoCache()
  @Get(':uid/deploy-keys')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(READ)
  async listDeployKeys(@Param('uid') uid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.listDeployKeys(memberUid, uid);
  }

  @NoCache()
  @Post(':uid/deploy-keys')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  @UsePipes(ZodValidationPipe)
  async createDeployKey(@Param('uid') uid: string, @Body() body: CreateAiAppDeployKeyDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.createDeployKey(memberUid, uid, body.environment);
  }

  @NoCache()
  @Post(':uid/deploy-keys/:keyUid/revoke')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  async revokeDeployKey(@Param('uid') uid: string, @Param('keyUid') keyUid: string, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.revokeDeployKey(memberUid, uid, keyUid);
  }

  /** Download the starter kit ZIP. Carries no token — the agent obtains a deploy credential at deploy time via the LabOS connect flow. */
  @NoCache()
  @Get('starter-kit/download')
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  async downloadStarterKit(@Req() req: any, @Res() res: Response) {
    const memberUid = await this.resolveMemberUid(req);
    const zip = this.starterKitService.buildZip();
    await this.aiAppsService.logKitDownloaded(memberUid);

    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="pln-ai-apps-starter-kit-v${AI_APPS_STARTER_KIT_VERSION}.zip"`,
      'Content-Length': zip.length.toString(),
    });
    res.send(zip);
  }

  /**
   * Live starter-kit version + what's new. Open (no token) so the agent in an
   * existing kit can check at the start of any chat; carries no endpoints,
   * member data or kit contents.
   */
  @NoCache()
  @Get('starter-kit/version')
  getStarterKitVersion() {
    return { version: AI_APPS_STARTER_KIT_VERSION, whatsNew: AI_APPS_STARTER_KIT_WHATS_NEW };
  }

  /**
   * Kit-update bundle for the agent in an existing kit: every kit file minus the
   * `app/` scaffold, plus the manifest. Same agent credential as deploy, so a
   * member without a valid token approves a connect session in LabOS first.
   */
  @NoCache()
  @Get('starter-kit/update')
  @UseGuards(AiAppTokenGuard)
  async downloadStarterKitUpdate(@Req() req: any, @Res() res: Response) {
    const zip = this.starterKitService.buildUpdateZip();
    await this.aiAppsService.logKitUpdateDownloaded(req.aiAppMemberUid);

    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="pln-ai-apps-starter-kit-update-v${AI_APPS_STARTER_KIT_VERSION}.zip"`,
      'Content-Length': zip.length.toString(),
    });
    res.send(zip);
  }

  /**
   * Deploy endpoint called by the member's AI agent, authenticated by the deploy
   * token. Accepts multipart/form-data: the app ZIP in `file` plus the metadata
   * fields. The backend uploads the ZIP to S3, queues the deploy and answers
   * 202 with `statusEndpoint` + `pollIntervalSec`; the build runs in the background.
   */
  @NoCache()
  @Post('deploy')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(AiAppTokenGuard)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: AI_APPS_MAX_ZIP_BYTES } }))
  @UsePipes(ZodValidationPipe)
  async deploy(@Req() req: any, @Body() body: DeployAppDto, @UploadedFile() file: Express.Multer.File) {
    return this.aiAppsService.deploy(req.aiAppMemberUid, body, file, req.aiAppClientName, req.aiAppKeyScope);
  }

  /**
   * Register a DRAFT app that needs runtime secrets (agent, deploy-token auth).
   * Same multipart shape as deploy plus `requiredEnvVars` (the env var NAMES).
   * Nothing is deployed yet — the response carries `appPageUrl`, the LabOS page
   * where the member enters the secret values and clicks Deploy.
   */
  @NoCache()
  @Post('draft')
  @UseGuards(AiAppTokenGuard)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: AI_APPS_MAX_ZIP_BYTES } }))
  @UsePipes(ZodValidationPipe)
  async registerDraft(@Req() req: any, @Body() body: RegisterDraftDto, @UploadedFile() file: Express.Multer.File) {
    return this.aiAppsService.registerDraft(req.aiAppMemberUid, body, file, req.aiAppClientName, req.aiAppKeyScope);
  }

  /**
   * Member-triggered deploy from the LabOS app page (draft flow + redeploys
   * after secret updates). Optionally carries `secrets` (name → value) which are
   * forwarded to the sandbox runner's secret store — never persisted here.
   * Blocks with a 400 listing the missing names if a required var has no value.
   * Answers 202 once the secrets are stored and the deploy is queued.
   */
  @NoCache()
  @Post(':uid/deploy')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(UserTokenCheckGuard, RbacGuard)
  @RequirePermissions(WRITE)
  @UsePipes(ZodValidationPipe)
  async deployDraft(@Param('uid') uid: string, @Body() body: DeployDraftDto, @Req() req: any) {
    const memberUid = await this.resolveMemberUid(req);
    return this.aiAppsService.deployDraft(memberUid, uid, body.secrets, body.environment ?? 'prod');
  }

  private parseTargetEnvironment(value?: string): 'prod' | 'preview' | undefined {
    if (value === undefined || value === '') return undefined;
    const raw = value.trim().toLowerCase();
    if (raw === 'prod') return 'prod';
    if (raw === 'preview' || raw === 'dev') return 'preview';
    throw new BadRequestException('environment must be prod or preview');
  }

  private optionalEnvironment(value?: string): { environment?: 'prod' | 'preview' } {
    const environment = this.parseTargetEnvironment(value);
    return environment ? { environment } : {};
  }

  /** Optional pin environment filter, 400ing on anything but prod / preview. */
  private parseFeedbackEnv(value?: string): 'prod' | 'preview' | undefined {
    if (value === undefined || value === '') return undefined;
    if (value === 'prod' || value === 'preview') return value;
    throw new BadRequestException(`Unknown env: ${value}`);
  }

  /** Optional feedback status filter (case-insensitive), 400ing on an unknown value. */
  private parseFeedbackStatus(value?: string): AiAppFeedbackStatus | undefined {
    if (value === undefined) {
      return undefined;
    }
    const status = value.toUpperCase();
    if (status !== 'NEW' && status !== 'VIEWED' && status !== 'IMPLEMENTED') {
      throw new BadRequestException(`status must be NEW, VIEWED or IMPLEMENTED, got: ${value}`);
    }
    return status;
  }

  /** Parse an optional numeric query param, 400ing on anything but a positive integer. */
  private parsePositiveInt(name: string, value?: string): number | undefined {
    if (value === undefined) {
      return undefined;
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new BadRequestException(`${name} must be a positive integer`);
    }
    return parsed;
  }

  /** Optional runner deploymentId filter for the log routes — rejected before it reaches the runner URL. */
  private parseDeploymentId(value?: string): string | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (!AI_APPS_LOG_DEPLOYMENT_ID_PATTERN.test(value)) {
      throw new BadRequestException('deploymentId must be 1-128 characters of letters, digits, ".", "_" or "-"');
    }
    return value;
  }

  private async assertDirectoryAdmin(req: any): Promise<void> {
    const memberUid = await this.resolveMemberUid(req);
    if (!(await this.authGateService.isDirectoryAdmin(memberUid))) {
      throw new ForbiddenException('Only a directory admin can manage the auth gate rollout');
    }
  }

  private async resolveMemberUid(req: any): Promise<string> {
    const memberUid = req.memberUid ?? req.user?.memberUid;
    if (memberUid) {
      return memberUid;
    }
    const email = req.userEmail ?? req.user?.email;
    if (email) {
      const member = await this.rbacService.findMemberByEmail(email);
      if (member) {
        return member.uid;
      }
    }
    throw new ForbiddenException('Could not resolve member for AI Apps request');
  }
}
