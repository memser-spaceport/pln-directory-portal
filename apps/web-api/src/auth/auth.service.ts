import {
  BadRequestException,
  CACHE_MANAGER,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import axios from 'axios';
import jwt_decode from 'jwt-decode';
import { Cache } from 'cache-manager';
import { MembersService } from '../members/members.service';
import { EmailOtpService } from '../otp/email-otp.service';
import { ModuleRef } from '@nestjs/core';
import { LogService } from '../shared/log.service';
import { AnalyticsService } from '../analytics/service/analytics.service';
import { ANALYTICS_EVENTS } from '../utils/constants';
import { PrismaService } from '../shared/prisma.service';
import { AuthMetrics, extractErrorCode, statusClassOf } from '../metrics/auth.metrics';
import { TeamsService } from '../teams/teams.service';
import { NotificationServiceClient } from '../notifications/notification-service.client';
import { applyDemoDayParticipantPolicyAssignments } from '../demo-days/demo-day-investor-policy.util';
import { LOGIN_TOKEN_TTL_SECONDS } from './auth.constants';
import { AuthClientTokenCache } from './auth-client-token-cache';
import { adminTeamUids } from '../team-roles/team-rights';

/** A hung auth node must fail the call. It must not hold the request open. */
const AUTH_HTTP_TIMEOUT_MS = 3000;

@Injectable()
export class AuthService implements OnModuleInit {
  private membersService: MembersService;
  private teamsService: TeamsService;
  constructor(
    private moduleRef: ModuleRef,
    private emailOtpService: EmailOtpService,
    private logger: LogService,
    @Inject(CACHE_MANAGER) private cacheService: Cache,
    private analyticsService: AnalyticsService,
    private prisma: PrismaService,
    private notificationServiceClient: NotificationServiceClient
  ) {}

  private readonly clientTokenCache = new AuthClientTokenCache(this.cacheService, 'auth client token');

  onModuleInit() {
    this.membersService = this.moduleRef.get(MembersService, { strict: false });
    this.teamsService = this.moduleRef.get(TeamsService, { strict: false });
  }

  private async authCall(op: string, fn: () => Promise<any>) {
    AuthMetrics.requests.inc({ op });
    const end = AuthMetrics.duration.startTimer({ op });
    try {
      return await fn();
    } catch (e) {
      const httpStatus = e?.response?.status ?? e?.status ?? e?.statusCode ?? 0;
      const statusClass = statusClassOf(httpStatus);
      const errorCode = extractErrorCode(e);
      AuthMetrics.errors.inc({
        op,
        status_class: statusClass,
        http_status: String(httpStatus),
        error_code: String(errorCode),
      });
      throw e;
    } finally {
      end();
    }
  }

  async createAuthRequest(authRequest) {
    const output = await this.authCall('create_auth_request', () =>
      axios.post(
        `${process.env.AUTH_API_URL}/auth`,
        {
          state: authRequest.state,
          client_id: process.env.AUTH_APP_CLIENT_ID,
        },
        { timeout: AUTH_HTTP_TIMEOUT_MS }
      )
    );
    return output.data.uid;
  }

  /**
   * Deletes the external user account in auth service and ext provider
   * @param externalAuthToken the access token received from ext provider for the user
   * @param externalAuthId the external id from ext provider for user
   * @returns true if deleted successfully
   */
  async deleteUserAccount(externalAuthToken: string, externalAuthId: string) {
    const clientToken = await this.getAuthClientToken();
    await this.authCall('delete_external_account', () =>
      axios.delete(`${process.env.AUTH_API_URL}/accounts/external/${encodeURIComponent(externalAuthId)}`, {
        headers: { Authorization: `Bearer ${clientToken}` },
        data: { token: externalAuthToken },
        timeout: AUTH_HTTP_TIMEOUT_MS,
      })
    );
    return true;
  }

  async getTokenAndUserInfo(tokenRequest) {
    const { id_token, access_token, refresh_token } = await this.getAuthTokens(tokenRequest);
    return this.mapAuthTokensToMemberSession(id_token, access_token, refresh_token);
  }

  /**
   * Issues a short-lived login JWT from auth-service for an existing Directory member.
   * Fails if no member exists for the email.
   */
  async issueLoginToken(email: string, expiresIn = LOGIN_TOKEN_TTL_SECONDS): Promise<string> {
    const normalizedEmail = email.trim().toLowerCase();
    const member = await this.membersService.findMemberByEmail(normalizedEmail);
    if (!member || member.deletedAt) {
      throw new BadRequestException('Member not found for this email');
    }

    const clientToken = await this.getClientToken();
    try {
      const resp = await this.authCall('issue_login_token', () =>
        axios.post(
          `${process.env.AUTH_API_URL}/auth/login-token`,
          { email: normalizedEmail, expiresIn },
          { headers: { Authorization: `Bearer ${clientToken}` }, timeout: AUTH_HTTP_TIMEOUT_MS }
        )
      );
      if (!resp.data?.token) {
        throw new InternalServerErrorException('Auth service did not return a login token');
      }
      return resp.data.token as string;
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof InternalServerErrorException) {
        throw error;
      }
      this.handleAuthErrors(error);
      throw error;
    }
  }

  /**
   * Redeems a login token via auth-service and maps to a Directory member session.
   */
  async redeemLoginToken(token: string) {
    let authTokens;
    try {
      const resp = await this.authCall('redeem_login_token', () =>
        axios.post(`${process.env.AUTH_API_URL}/auth/login-token/redeem`, { token }, { timeout: AUTH_HTTP_TIMEOUT_MS })
      );
      authTokens = resp.data;
    } catch (error) {
      this.handleAuthErrors(error);
      throw error;
    }

    const { id_token, access_token, refresh_token } = authTokens;
    return this.mapAuthTokensToMemberSession(id_token, access_token, refresh_token, { isAutoLogin: true });
  }

  async impersonateMember(email: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const member = await this.membersService.findMemberByEmail(normalizedEmail);
    if (!member || member.deletedAt) {
      throw new NotFoundException('Member not found for this email');
    }

    const loginToken = await this.issueLoginToken(normalizedEmail);
    let authTokens;
    try {
      const resp = await this.authCall('redeem_login_token', () =>
        axios.post(
          `${process.env.AUTH_API_URL}/auth/login-token/redeem`,
          { token: loginToken },
          { timeout: AUTH_HTTP_TIMEOUT_MS }
        )
      );
      authTokens = resp.data;
    } catch (error) {
      this.handleAuthErrors(error);
      throw error;
    }

    const { id_token, access_token, refresh_token } = authTokens ?? {};
    if (!access_token || !refresh_token || !id_token) {
      throw new InternalServerErrorException('Auth service did not return session tokens');
    }

    const decoded = this.decodeAuthIdToken(id_token);
    if (!decoded.email || decoded.email.toLowerCase() !== normalizedEmail) {
      throw new InternalServerErrorException('Auth service returned a session for a different account');
    }

    return {
      authToken: access_token,
      refreshToken: refresh_token,
      userInfo: this.memberToUserInfo(member),
    };
  }

  private async mapAuthTokensToMemberSession(
    id_token: string,
    access_token: string,
    refresh_token: string,
    opts: { isAutoLogin?: boolean } = {}
  ) {
    const { isAutoLogin = false } = opts;
    const decoded: any = await this.decodeAuthIdToken(id_token);

    const email: string | null = decoded?.email ?? null;
    const externalId: string | null = decoded?.externalId ?? decoded?.sub ?? null;

    this.logger.info(`AuthService.mapAuthTokensToMemberSession → email=${email}, externalId=${externalId}`);

    if (!email) {
      this.logger.info(
        `AuthService.mapAuthTokensToMemberSession → No email in id_token for externalId=${externalId}. Starting account linking flow.`
      );
      return {
        accessToken: access_token,
        refreshToken: refresh_token,
        idToken: id_token,
        isAccountLinking: true,
      };
    }

    let foundUser = externalId != null ? await this.membersService.findMemberByExternalId(externalId) : null;

    if (foundUser) {
      if (foundUser.deletedAt) {
        this.logger.error(
          `AuthService.mapAuthTokensToMemberSession → Login attempt for deleted member [uid=${foundUser.uid}, email=${
            foundUser.email
          }]. Reason: ${foundUser.deletionReason || 'not specified'}`
        );
        throw new ForbiddenException(foundUser.deletionReason || 'Your account has been deactivated.');
      }

      if (foundUser.email === email) {
        this.logger.info(
          `AuthService.mapAuthTokensToMemberSession → Member found by externalId=${externalId} and email matches. uid=${foundUser.uid}`
        );

        const approvedUser = await this.checkApproveOnLoginMember(foundUser);
        const upgradedUser = await this.checkAndUpgradeDemoDayParticipant(approvedUser);

        await this.trackLoginEvent(upgradedUser, { isAutoLogin });

        return {
          userInfo: this.memberToUserInfo(upgradedUser),
          refreshToken: refresh_token,
          idToken: id_token,
          accessToken: access_token,
        };
      } else {
        this.logger.error(
          `AuthService.mapAuthTokensToMemberSession → Email mismatch for uid=${foundUser.uid}. stored=${foundUser.email}, token=${email}`
        );
        return {
          isEmailChanged: true,
        };
      }
    }

    foundUser = await this.membersService.findMemberByEmail(email);

    if (foundUser) {
      if (foundUser.deletedAt) {
        this.logger.error(
          `AuthService.mapAuthTokensToMemberSession → Login attempt for deleted member [uid=${foundUser.uid}, email=${
            foundUser.email
          }]. Reason: ${foundUser.deletionReason || 'not specified'}`
        );
        throw new ForbiddenException(foundUser.deletionReason || 'Your account has been deactivated.');
      }

      if (foundUser.externalId) {
        this.logger.error(
          `AuthService.mapAuthTokensToMemberSession → Member [uid=${foundUser.uid}, email=${foundUser.email}] already has externalId=${foundUser.externalId}, new externalId=${externalId}`
        );
        return {
          isDeleteAccount: true,
        };
      } else {
        this.logger.info(
          `AuthService.mapAuthTokensToMemberSession → Attaching externalId=${externalId} to existing member with email=${email}`
        );

        if (externalId) {
          await this.membersService.updateExternalIdByEmail(email, externalId);
        } else {
          this.logger.info(
            `AuthService.mapAuthTokensToMemberSession → externalId is null while trying to attach it to member with email=${email}`
          );
        }

        const approvedUser = await this.checkApproveOnLoginMember(foundUser);
        const upgradedUser = await this.checkAndUpgradeDemoDayParticipant(approvedUser);
        await this.trackLoginEvent(upgradedUser, { isAutoLogin });

        return {
          userInfo: this.memberToUserInfo(upgradedUser),
          refreshToken: refresh_token,
          idToken: id_token,
          accessToken: access_token,
        };
      }
    }

    this.logger.error(
      `AuthService.mapAuthTokensToMemberSession → No member found for externalId=${externalId} or email=${email}`
    );

    throw new NotFoundException('Member not found for provided SSO credentials.');
  }

  async verifyAndSendEmailOtp(email: string) {
    // Throw error if user email is not available in members directory
    const foundUser = await this.membersService.findMemberByEmail(email);
    if (!foundUser) {
      throw new BadRequestException(
        "The entered email doesn't match an email in the directory records. Please try again or contact support"
      );
    }
    // Send OTP
    return await this.emailOtpService.sendEmailOtp(email);
  }

  async resendEmailOtp(otpToken: string) {
    return await this.emailOtpService.resendEmailOtp(otpToken);
  }

  async verifyEmailOtpAndLinkAccount(otp, otpToken, idToken) {
    // Verify Otp
    const { recipient, valid } = await this.emailOtpService.verifyEmailOtp(otp, otpToken);

    if (!valid) {
      return { valid };
    }

    // If user doesnt exist, throw error
    const foundUser = await this.membersService.findMemberByEmail(recipient);
    if (!foundUser) {
      throw new ForbiddenException('Please login and try again');
    }

    // Link account by email
    const newTokens = await this.linkEmailWithAuthAccount(foundUser?.email, idToken);

    // format userinfo
    const userInfo = this.memberToUserInfo(foundUser);

    // If user already has externalId then send new token directly
    if (foundUser.externalId) {
      // Track login event
      await this.trackLoginEvent(foundUser);
      return {
        userInfo,
        refreshToken: newTokens.refresh_token,
        idToken: newTokens.id_token,
        accessToken: newTokens.access_token,
      };
    }
    // Get external Id
    const { externalId } = this.decodeAuthIdToken(newTokens.id_token);

    // Update External Id and return new tokens
    await this.membersService.updateExternalIdByEmail(foundUser.email, externalId);
    // Track login event
    await this.trackLoginEvent(foundUser);
    return {
      refreshToken: newTokens.refresh_token,
      idToken: newTokens.id_token,
      accessToken: newTokens.access_token,
      userInfo: { ...userInfo, isFirstTimeLogin: true },
    };
  }

  async updateEmailInAuth(newEmail, oldEmail, externalId) {
    const clientToken = await this.getAuthClientToken();
    let linkResult;
    try {
      linkResult = await this.authCall('update_email', () =>
        this.getAuthApi().patch(
          `/admin/accounts/email`,
          {
            email: newEmail.toLowerCase().trim(),
            existingEmail: oldEmail.toLowerCase().trim(),
            userId: externalId,
            deleteAndReplace: true,
          },
          {
            headers: {
              Authorization: `Bearer ${clientToken}`,
            },
          }
        )
      );
    } catch (error) {
      this.handleAuthErrors(error);
    }
    return linkResult.data;
  }

  checkIfTokenAttached = (request) => {
    const token = this.extractTokenFromHeader(request);
    if (!token) {
      throw new UnauthorizedException('Invalid Session. Please login and try again');
    } else {
      return token;
    }
  };

  extractTokenFromHeader(request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }

  validateToken = async (request, token) => {
    const validationResult: any = await this.authCall('introspect', () =>
      axios.post(`${process.env.AUTH_API_URL}/auth/introspect`, { token: token }, { timeout: AUTH_HTTP_TIMEOUT_MS })
    );
    if (validationResult?.data?.active && validationResult?.data?.email) {
      request['userEmail'] = validationResult.data.email;
      return request;
    } else {
      throw new UnauthorizedException();
    }
  };

  /*********************** PRIVATE METHODS ****************************/

  /**
   * Track login event
   * @param foundUser
   */
  private async trackLoginEvent(foundUser, opts: { isAutoLogin?: boolean } = {}) {
    return await this.analyticsService.trackEvent({
      name: foundUser.externalId ? ANALYTICS_EVENTS.AUTH.USER_LOGIN : ANALYTICS_EVENTS.AUTH.USER_FIRST_LOGIN,
      distinctId: foundUser.uid,
      properties: {
        uid: foundUser.uid,
        email: foundUser.email,
        name: foundUser.name,
        isAutoLogin: opts.isAutoLogin ?? false,
      },
    });
  }

  private async getClientToken() {
    const response = await this.authCall('client_token', () =>
      axios.post(
        `${process.env.AUTH_API_URL}/auth/token`,
        {
          client_id: process.env.AUTH_APP_CLIENT_ID,
          client_secret: process.env.AUTH_APP_CLIENT_SECRET,
          grant_type: 'client_credentials',
          grantTypes: ['client_credentials', 'authorization_code', 'refresh_token'],
        },
        { timeout: AUTH_HTTP_TIMEOUT_MS }
      )
    );
    return response.data.access_token;
  }

  private async linkEmailWithAuthAccount(email: string | null, userIdToken: string) {
    const clientToken = await this.getAuthClientToken();
    let linkResult;
    try {
      linkResult = await this.authCall('link_account', () =>
        this.getAuthApi().put(
          `/admin/accounts`,
          { token: userIdToken, email: email?.toLowerCase().trim() },
          {
            headers: {
              Authorization: `Bearer ${clientToken}`,
            },
          }
        )
      );
    } catch (error) {
      this.handleAuthErrors(error);
    }

    return linkResult.data;
  }

  private async getAuthTokens({ grantType, refreshToken, code, exchangeRequestId, exchangeRequestToken }) {
    const payload = {
      client_id: process.env.AUTH_APP_CLIENT_ID,
      client_secret: process.env.AUTH_APP_CLIENT_SECRET,
      grant_type: grantType,
    };
    let result;

    if (grantType === 'authorization_code') {
      (payload['redirect_uri'] = `${process.env.WEB_UI_BASE_URL}/members/verify-member`), (payload['code'] = code);
    } else if (grantType === 'refresh_token') {
      payload['refresh_token'] = refreshToken;
    } else if (grantType === 'token_exchange') {
      payload['token'] = exchangeRequestToken;
      payload['auth_request_id'] = exchangeRequestId;
    }

    try {
      result = await this.authCall(`get_tokens.${grantType}`, () =>
        axios.post(`${process.env.AUTH_API_URL}/auth/token`, payload, { timeout: AUTH_HTTP_TIMEOUT_MS })
      );
      return result.data;
    } catch (error) {
      this.handleAuthErrors(error);
    }
  }

  private decodeAuthIdToken(token: string) {
    const decoded: any = jwt_decode(token);
    return { email: decoded.email, externalId: decoded.sub };
  }

  private memberToUserInfo(memberInfo) {
    const team = memberInfo.teamMemberRoles?.find((role) => role.mainTeam)?.team || memberInfo.teamMemberRoles[0]?.team;
    return {
      isFirstTimeLogin: memberInfo?.externalId ? false : true,
      name: memberInfo.name,
      email: memberInfo.email,
      profileImageUrl: memberInfo.image?.url,
      uid: memberInfo.uid,
      roles: memberInfo.memberRoles?.map((r) => r.name),
      leadingTeams: memberInfo.teamMemberRoles?.filter((role) => role.teamLead).map((role) => role.teamUid),
      adminTeams: adminTeamUids(memberInfo.teamMemberRoles),
      mainTeamName: team?.name,
      memberState: memberInfo.memberApproval?.state ?? 'PENDING',
      isTierViewer: memberInfo.isTierViewer ?? false,
      signUpSource: memberInfo.signUpSource,
    };
  }

  private getAuthApi() {
    const authOtpService = axios.create({
      baseURL: `${process.env.AUTH_API_URL}`,
      timeout: AUTH_HTTP_TIMEOUT_MS,
    });
    authOtpService.interceptors.response.use(
      (response) => response,
      (error) => {
        const originalRequest = error.config;
        if (error.response.status === 401 && !originalRequest._retry) {
          originalRequest._retry = true;
          return this.getClientToken().then((accessToken) => {
            void this.clientTokenCache.save(accessToken);
            originalRequest.headers.Authorization = `Bearer ${accessToken}`;
            return axios(originalRequest);
          });
        }
        return Promise.reject(error);
      }
    );

    return authOtpService;
  }

  private handleAuthErrors(error) {
    if (error?.response?.status === 401) {
      throw new UnauthorizedException('Unauthorized');
    } else if (error?.response?.status === 400 && error?.response?.data?.errorCode === 'EOTP005') {
      throw new UnauthorizedException('Unauthorized');
    } else if (error?.response?.status === 400 && error?.response?.data?.errorCode === 'EOTP003') {
      throw new ForbiddenException('MAX_OTP_ATTEMPTS_REACHED');
    } else if (error?.response?.status === 400 && error?.response?.data?.errorCode === 'EATH010') {
      throw new ForbiddenException('ACCOUNT_ALREADY_LINKED');
    } else if (error?.response?.status === 400 && error?.response?.data?.errorCode === 'EATH002') {
      throw new ForbiddenException('ACCOUNT_ALREADY_LINKED');
    } else if (error?.response?.status === 400 && error?.response?.data?.errorCode === 'EOTP006') {
      throw new ForbiddenException('MAX_RESEND_ATTEMPTS_REACHED');
    } else if (error?.response?.status === 400 && error?.response?.data?.errorCode === 'EOTP004') {
      throw new BadRequestException('CODE_EXPIRED');
    } else if (error?.response?.status === 400 && error?.response?.data?.errorCode === 'EATH004') {
      throw new UnauthorizedException('Invalid or expired refresh token');
    } else {
      throw new InternalServerErrorException('Unexpected error. Please try again', { cause: error });
    }
  }

  private async getAuthClientToken() {
    const tokenFromMemory = await this.clientTokenCache.read();
    if (tokenFromMemory) {
      return tokenFromMemory;
    }
    const newClientToken = await this.getClientToken();
    void this.clientTokenCache.save(newClientToken);
    return newClientToken;
  }

  private async checkApproveOnLoginMember(member: any): Promise<any> {
    if (!member?.approveOnLogin) {
      return member;
    }

    const approval = member.memberApproval;
    if (!approval || approval.state !== 'PENDING') {
      await this.prisma.member.update({
        where: { uid: member.uid },
        data: { approveOnLogin: false },
      });
      return member;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.memberApproval.update({
        where: { memberUid: member.uid },
        data: {
          state: 'APPROVED',
          reviewedAt: new Date(),
          reason: 'Auto-approved on login for team pitch',
        },
      });
      await tx.member.update({
        where: { uid: member.uid },
        data: { approveOnLogin: false, isVerified: true },
      });
    });

    const refreshed = await this.membersService.findMemberByEmail(member.email);
    return refreshed ?? { ...member, memberState: 'APPROVED', approveOnLogin: false };
  }

  private async checkAndUpgradeDemoDayParticipant(member: any): Promise<any> {
    if (member.memberApproval?.state !== 'PENDING' && !!member.externalId) {
      return member;
    }

    // Check if member has invited demo day participants
    const invitedParticipant = await this.prisma.demoDayParticipant.findFirst({
      where: {
        memberUid: member.uid,
        status: { in: ['INVITED', 'ENABLED'] },
        isDeleted: false,
      },
      include: {
        demoDay: { select: { host: true } },
      },
    });

    if (!invitedParticipant) {
      return member;
    }

    const nextMemberState = 'APPROVED';

    // Update member access level and participant status in transaction
    await this.prisma.$transaction(async (tx) => {
      await tx.memberApproval.upsert({
        where: { memberUid: member.uid },
        update: {
          state: nextMemberState as any,
          reason: 'Demo day participant invitation accepted',
          reviewedAt: new Date(),
        },
        create: {
          memberUid: member.uid,
          state: nextMemberState as any,
          requestedByUid: member.uid,
          reviewedByUid: null,
          reason: 'Demo day participant invitation accepted',
          reviewedAt: new Date(),
        },
      });

      await applyDemoDayParticipantPolicyAssignments(
        tx,
        member.uid,
        invitedParticipant.type,
        invitedParticipant.demoDay?.host
      );

      // Save previous status for analytics
      const prevStatus = invitedParticipant.status;

      // Update participant status to enabled
      const updatedParticipant = await tx.demoDayParticipant.update({
        where: { uid: invitedParticipant.uid },
        data: {
          status: 'ENABLED',
          statusUpdatedAt: new Date(),
        },
      });

      // Update access levels for all teams the member belongs to
      const memberTeams = await tx.teamMemberRole.findMany({
        where: { memberUid: member.uid },
        select: { teamUid: true },
      });

      // Update each team's access level if they were previously L0
      for (const teamRole of memberTeams) {
        await this.teamsService.updateTeamAccessLevel(teamRole.teamUid, tx);
      }

      if (invitedParticipant.type === 'INVESTOR') {
        await this.trackInvestorSign(member, invitedParticipant, nextMemberState);
      }

      // Track participant status change (INVITED -> ENABLED)
      // Note: using plain string for event name to avoid touching constants
      await this.analyticsService.trackEvent({
        name: 'demo-day-participant-status-changed',
        distinctId: member.uid,
        properties: {
          memberUid: member.uid,
          email: member.email,
          demoDayUid: invitedParticipant.demoDayUid,
          participantUid: invitedParticipant.uid,
          type: invitedParticipant.type,
          fromStatus: prevStatus,
          toStatus: updatedParticipant.status,
        },
      });
    });

    this.logger.info(
      `Upgraded demo day participant: member=${member.uid}, type=${invitedParticipant.type}, memberState=${nextMemberState}`
    );

    // Return updated member
    return {
      ...member,
      memberState: nextMemberState,
    };
  }

  /**
   * Track "investor sign" event once investor is enabled/upgraded
   * (This is additive only; no changes to existing code paths)
   */
  private async trackInvestorSign(member: any, invitedParticipant: any, newMemberState: string) {
    await this.analyticsService.trackEvent({
      name: 'investor-invitation-accepted',
      distinctId: member.uid,
      properties: {
        uid: member.uid,
        email: member.email,
        name: member.name,
        demoDayUid: invitedParticipant.demoDayUid,
        participantUid: invitedParticipant.uid,
        newMemberState,
      },
    });
  }

  async reportAuthLinkIssue(name: string, email: string) {
    const adminEmailIdsFromEnv = process.env.SES_ADMIN_EMAIL_IDS;
    const adminEmailIds = adminEmailIdsFromEnv?.split('|') ?? [];

    const payload = {
      isPriority: true,
      deliveryChannel: 'EMAIL',
      templateName: 'AUTH_LINK_ISSUE_REPORT',
      recipientsInfo: {
        to: adminEmailIds,
      },
      deliveryPayload: {
        body: {
          name: `${name || 'Unknown Name'} (unverified, entered by the sender)`,
          email: `${email || 'Unknown Email'} (unverified, entered by the sender)`,
        },
      },
      entityType: 'AUTH',
      actionType: 'LINK_ISSUE_REPORT',
      sourceMeta: {
        activityId: '',
        activityType: 'AUTH_LINK_ISSUE',
        activityUserId: '',
        activityUserName: name,
      },
      targetMeta: {
        emailId: email,
        userId: '',
        userName: name,
      },
    };

    await this.notificationServiceClient.sendNotification(payload);
    return { message: 'Issue reported successfully' };
  }
}
