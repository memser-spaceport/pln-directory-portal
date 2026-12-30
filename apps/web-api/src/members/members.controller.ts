import {
  Body,
  Controller,
  Param,
  Req,
  UseGuards,
  UsePipes,
  UseInterceptors,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  CacheTTL,
  Patch,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { candidateSummarySourceChanged } from '../candidate-ai-summaries/candidate-ai-summaries.events';
import { presentAdminOnlyMemberFieldsForViewer } from './member-visibility';
import { ApiNotFoundResponse, ApiParam } from '@nestjs/swagger';
import { Api, ApiDecorator, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import {
  MemberDetailQueryParams,
  MemberQueryParams,
  ResponseMemberDetailSchema,
  ResponseMemberWithRelationsSchema,
  ChangeEmailRequestDto,
  SendEmailOtpRequestDto,
  MemberFilterQueryParams,
  AutocompleteQueryParams,
  MembersForNodebbRequestDto,
  UpdateMemberInvestorSettingRequestDto,
  UiFlagsPatchSchema,
} from 'libs/contracts/src/schema';
import { apiMembers } from '../../../../libs/contracts/src/lib/contract-member';
import { ApiQueryFromZod } from '../decorators/api-query-from-zod';
import { ApiOkResponseFromZod } from '../decorators/api-response-from-zod';
import { NOT_FOUND_GLOBAL_RESPONSE_SCHEMA } from '../utils/constants';
import { PrismaQueryBuilder } from '../utils/prisma-query-builder';
import { ENABLED_RETRIEVAL_PROFILE } from '../utils/prisma-query-builder/profile/defaults';
import { prismaQueryableFieldsFromZod } from '../utils/prisma-queryable-fields-from-zod';
import { MembersService } from './members.service';
import { InvestorProfileService } from './investor-profile.service';
import { MemberJobAspirantFlagsService } from './member-job-aspirant-flags.service';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { NoCache } from '../decorators/no-cache.decorator';
import { AuthGuard } from '../guards/auth.guard';
import { UserAccessTokenValidateGuard } from '../guards/user-access-token-validate.guard';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { LogService } from '../shared/log.service';
import { ParticipantsReqValidationPipe } from '../pipes/participant-request-validation.pipe';
import { IsVerifiedMemberInterceptor } from '../interceptors/verified-member.interceptor';
import { QueryCache } from '../decorators/query-cache.decorator';
import {
  isRequestAuthenticated,
  MEMBER_CONTACT_FIELDS,
  MEMBER_PRIVATE_FIELDS,
  sanitizeMemberContactsForViewer,
  sanitizeMembersContactsForViewer,
} from './member-contact-sanitizer';
import { assignJobSearchStatusFromInput, presentJobSearchStatusForViewer } from './job-search-status';
import { presentEmailForViewer } from './inactive-email';
import { presentEventGuestsForViewer } from './member-event-guests';
import { parseMemberSelfUpdate } from './member-self-update';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';

const server = initNestServer(apiMembers);
type RouteShape = typeof server.routeShapes;

@Controller()
@NoCache()
export class MemberController {
  constructor(
    private readonly membersService: MembersService,
    private readonly investorProfileService: InvestorProfileService,
    private logger: LogService,
    private readonly jobAspirantFlags: MemberJobAspirantFlagsService,
    private readonly profileActivity: ProfileActivityService,
    private readonly eventEmitter: EventEmitter2
  ) {}

  // Declared before `getMember` so `crawl-index` isn't taken for a member uid.
  @Api(server.route.getMemberCrawlIndex)
  @NoCache()
  async getMemberCrawlIndex() {
    return this.membersService.listCrawlIndex();
  }

  /**
   * Retrieves a list of members based on query parameters.
   * Builds a Prisma query from the queryable fields and adds filters for names, roles, and recent members.
   *
   * @param request - HTTP request object containing query parameters
   * @returns Array of members with related data
   */
  @Api(server.route.getMembers)
  @ApiQueryFromZod(MemberQueryParams)
  @ApiOkResponseFromZod(ResponseMemberWithRelationsSchema.array())
  @UseGuards(OptionalUserTokenCheckGuard)
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @NoCache()
  async findAll(@Req() request: Request) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema);
    delete (queryableFields as { jobSearchStatus?: unknown }).jobSearchStatus;
    const isAuthenticated = isRequestAuthenticated(request as any);
    if (!isAuthenticated) {
      // Output is sanitized for guests, so filtering on those fields would still leak them (match / no-match).
      for (const field of [...MEMBER_CONTACT_FIELDS, ...MEMBER_PRIVATE_FIELDS, 'linkedinProfile']) {
        delete (queryableFields as Record<string, unknown>)[field];
      }
    }
    const queryParams = request.query;
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(queryParams);
    const { name__icontains, isHost, isSpeaker, isSponsor } = queryParams;
    if (name__icontains) {
      delete builtQuery.where?.name;
    }
    if (isHost || isSpeaker || isSponsor) {
      //Remove isHost and isSpeaker from the default query since it is to be added in eventGuest.
      delete builtQuery.where?.isHost;
      delete builtQuery.where?.isSpeaker;
      delete builtQuery.where?.isSponsor;
    }
    builtQuery.where = {
      AND: [
        builtQuery.where,
        this.membersService.buildNameFilters(queryParams),
        this.membersService.buildRoleFilters(queryParams),
        this.membersService.buildRecentMembersFilter(queryParams),
        this.membersService.buildParticipationTypeFilter(queryParams),
      ],
    };
    // Allow a boolean-only non-empty Office Hours filter for both guests and signed-in viewers
    // without exposing substring/prefix filtering on the officeHours URL itself.
    if (request.query['officeHours__not'] === 'null') {
      builtQuery.where.AND.push({
        officeHours: {
          not: null,
        },
      });
      builtQuery.where.AND.push({
        officeHours: {
          not: '',
        },
      });
    }
    const result = await this.membersService.findAll(builtQuery);
    const members = sanitizeMembersContactsForViewer(result.members, isAuthenticated);
    const viewerEmail = (request as Request & { userEmail?: string }).userEmail;
    return { ...result, members: await this.jobAspirantFlags.flagForViewer(members, viewerEmail) };
  }

  /**
   * Retrieves a list of members by their UIDs.
   * Returns simplified member data with only UID, name, and email.
   *
   * @param body - Request body containing an array of member UIDs
   * @returns Array of simplified member data
   */
  @Api(server.route.getMembersByIds)
  @UseGuards(ServiceAuthGuard)
  @NoCache()
  async findMembersByIds(@ApiDecorator() { body }: RouteShape['getMembersByIds']) {
    return await this.membersService.findMembersByIds(body.memberIds);
  }

  /**
   * Retrieves member roles based on query parameters with their counts.
   * Builds a Prisma query and applies filters to return roles with the count of associated members.
   *
   * @param request - HTTP request object containing query parameters
   * @returns Array of roles with member counts
   */
  @Api(server.route.getMemberRoles)
  @UseGuards(OptionalUserTokenCheckGuard)
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @NoCache()
  async getMemberRoleFilters(@Req() request: Request) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema);
    delete (queryableFields as { jobSearchStatus?: unknown }).jobSearchStatus;
    if (!isRequestAuthenticated(request as any)) {
      for (const field of [...MEMBER_CONTACT_FIELDS, ...MEMBER_PRIVATE_FIELDS, 'linkedinProfile']) {
        delete (queryableFields as Record<string, unknown>)[field];
      }
    }
    const queryParams = request.query;
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(queryParams);
    const { name__icontains, isHost, isSpeaker, isSponsor } = queryParams;
    if (name__icontains) {
      delete builtQuery.where?.name;
    }
    if (isHost || isSpeaker || isSponsor) {
      //Remove isHost and isSpeaker from the default query since it is to be added in eventGuest.
      delete builtQuery.where?.isHost;
      delete builtQuery.where?.isSpeaker;
      delete builtQuery.where?.isSponsor;
    }
    builtQuery.where = {
      AND: [
        builtQuery.where,
        this.membersService.buildNameFilters(queryParams),
        this.membersService.buildRecentMembersFilter(queryParams),
        ,
        this.membersService.buildParticipationTypeFilter(queryParams),
        { isServiceAccount: false },
      ],
    };
    if (request.query['officeHours__not'] === 'null') {
      builtQuery.where.AND.push({ officeHours: { not: null } }, { officeHours: { not: '' } });
    }
    return await this.membersService.getRolesWithCount(builtQuery, queryParams);
  }

  /**
   * Retrieves member filters.
   *
   * @param request - HTTP request object containing query parameters
   * @returns return list of member filters.
   */
  @Api(server.route.getMemberFilters)
  @UseGuards(OptionalUserTokenCheckGuard)
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @NoCache()
  async getMembersFilter(@Req() request: Request) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema);
    delete (queryableFields as { jobSearchStatus?: unknown }).jobSearchStatus;
    if (!isRequestAuthenticated(request as any)) {
      for (const field of [...MEMBER_CONTACT_FIELDS, ...MEMBER_PRIVATE_FIELDS, 'linkedinProfile']) {
        delete (queryableFields as Record<string, unknown>)[field];
      }
    }
    const queryParams = request.query;
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(queryParams);
    const { name__icontains, isHost, isSpeaker, isSponsor } = queryParams;
    if (name__icontains) {
      delete builtQuery.where?.name;
    }
    if (isHost || isSpeaker || isSponsor) {
      //Remove isHost and isSpeaker from the default query since it is to be added in eventGuest.
      delete builtQuery.where?.isHost;
      delete builtQuery.where?.isSpeaker;
      delete builtQuery.where?.isSponsor;
    }
    builtQuery.where = {
      AND: [
        builtQuery.where,
        this.membersService.buildNameFilters(queryParams),
        this.membersService.buildRoleFilters(queryParams),
        this.membersService.buildRecentMembersFilter(queryParams),
        ,
        this.membersService.buildParticipationTypeFilter(queryParams),
        { isServiceAccount: false },
      ],
    };
    if (request.query['officeHours__not'] === 'null') {
      builtQuery.where.AND.push({ officeHours: { not: null } }, { officeHours: { not: '' } });
    }
    return await this.membersService.getMemberFilters(builtQuery);
  }

  /**
   * Retrieves details of a specific member by UID.
   * Builds a query for member details including relations and profile data.
   *
   * @param request - HTTP request object containing query parameters
   * @param uid - UID of the member to fetch
   * @returns Member details with related data
   */
  @Api(server.route.getMember)
  @ApiParam({ name: 'uid', type: 'string' })
  @ApiNotFoundResponse(NOT_FOUND_GLOBAL_RESPONSE_SCHEMA)
  @ApiOkResponseFromZod(ResponseMemberDetailSchema)
  @ApiQueryFromZod(MemberDetailQueryParams)
  @UseGuards(OptionalUserTokenCheckGuard)
  @NoCache()
  async findOne(@Req() request: Request, @ApiDecorator() { params: { uid } }: RouteShape['getMember']) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema);
    const builder = new PrismaQueryBuilder(queryableFields, ENABLED_RETRIEVAL_PROFILE);
    const builtQuery = builder.build(request.query);
    const member = await this.membersService.findOne(uid, builtQuery);

    if (!member) {
      this.logger.error(`Member not found: uid=${uid}`);
      throw new NotFoundException('Member not found');
    }

    const isAuthenticated = isRequestAuthenticated(request as any);
    const visible = await this.withViewerGatedFields(
      sanitizeMemberContactsForViewer(member, isAuthenticated),
      request as Request & { userEmail?: string },
      uid
    );
    if (!isAuthenticated) {
      return visible;
    }
    return { ...visible, inactiveTeamMemberRoles: await this.membersService.listClosedTeamRoles(uid) };
  }

  /**
   * Updates member details based on the provided participant request data.
   * Uses a validation pipe to ensure that the request is valid before processing.
   *
   * @param id - ID of the member to update
   * @param body - Request body containing member data to update
   * @param req - HTTP request object containing user email
   * @returns Updated member data
   */
  @Api(server.route.modifyMember)
  @UseGuards(UserTokenValidation)
  @UsePipes(new ParticipantsReqValidationPipe())
  async updateMember(@Param('uid') uid, @Body() participantsRequest, @Req() req) {
    this.auditMemberUpdate('modifyMember', req.userEmail, uid);
    const requestor = await this.membersService.findMemberByEmail(req.userEmail);
    const { referenceUid, participantType } = participantsRequest;
    if (participantType !== 'MEMBER') {
      throw new BadRequestException('participantType must be MEMBER');
    }
    // The write goes to the path uid, so that is the uid the requestor must own.
    if (!requestor.isDirectoryAdmin && uid !== requestor.uid) {
      throw new ForbiddenException(`Member isn't authorized to update the member`);
    }
    if (referenceUid && referenceUid !== uid) {
      throw new BadRequestException('referenceUid must match the member uid in the path');
    }
    // Non-admins can only edit themselves (checked above), so compare against the requestor's own flag:
    // profile forms resend it unchanged, and only a change needs admin rights.
    const { isVerified } = participantsRequest.newData;
    if (
      isVerified !== undefined &&
      Boolean(isVerified) !== Boolean(requestor.isVerified) &&
      !this.membersService.checkIfAdminUser(requestor)
    ) {
      throw new ForbiddenException(`Member isn't authorized to verify a member`);
    }
    const updated = await this.membersService.updateMemberFromParticipantsRequest(
      uid,
      participantsRequest,
      requestor.email,
      requestor.isDirectoryAdmin
    );
    // LAB-3506: only the member's own edit counts as a profile update.
    await this.profileActivity.memberEdited(uid, req.userEmail);
    return updated;
  }

  /**
   * Updates a member's preference settings.
   *
   * @param id - UID of the member whose preferences will be updated
   * @param body - Request body containing preference data
   * @param req - HTTP request object
   * @returns Updated preference data
   */
  @Api(server.route.modifyMemberPreference)
  @UseGuards(AuthGuard)
  async updatePrefernce(@Param('uid') id, @Body() body) {
    const preference = body;
    return await this.membersService.updatePreference(id, preference);
  }

  @Api(server.route.updateRole)
  @UseGuards(UserTokenValidation)
  @Patch('/members/:uid/self-role')
  async updateOwnRole(@Param('uid') uid: string, @Body() body: any, @Req() req: any) {
    this.auditMemberUpdate('updateRole', req.userEmail, uid);

    const requestor = await this.membersService.findMemberByEmail(req.userEmail);
    if (!requestor) {
      throw new NotFoundException(`Requestor not found for ${req.userEmail}`);
    }

    if (uid !== requestor.uid && !requestor.isDirectoryAdmin) {
      throw new ForbiddenException(`Member isn't authorized to update the role of another member`);
    }

    if (typeof body.role !== 'string' || body.role.trim() === '') {
      throw new BadRequestException('role must be a non-empty string');
    }

    const roleName = body.role.trim();

    const updated = await this.membersService.setMemberRole(uid, roleName);
    await this.profileActivity.memberEdited(uid, req.userEmail);
    return updated;
  }

  @Api(server.route.updateMember)
  @UseGuards(UserTokenValidation)
  async updateMemberByUid(@Param('uid') uid, @Body() body, @Req() req) {
    this.auditMemberUpdate('updateMember', req.userEmail, uid);
    const requestor = await this.membersService.findMemberByEmail(req.userEmail);
    if (!requestor.isDirectoryAdmin && uid !== requestor.uid) {
      throw new ForbiddenException(`Member isn't authorized to update the member`);
    }
    const update: Record<string, unknown> = parseMemberSelfUpdate(body);
    /**
     * `updateMemberByUid` hands its data straight to `prisma.member.update`, so
     * anything arriving on the wire has to already speak Prisma. Every other
     * field on this route is a scalar and needs no translation; the job search
     * status is an enum, and the values the API documents and returns
     * ("open-to-right-role") are not the values the column stores
     * (OPEN_TO_RIGHT_ROLE). Without this the write fails Prisma validation,
     * even though the read path maps the other way perfectly — so the field
     * could be read but never set.
     *
     * Mapped here rather than in the service because the service method is
     * also called internally with values that are already Prisma enums, and
     * `toPrismaJobSearchStatus` accepts only wire values. This is the wire
     * boundary; that one isn't.
     */
    assignJobSearchStatusFromInput(update, update);
    const updated = await this.membersService.updateMemberByUid(uid, update);
    // Here and not in `updateMemberByUid`, which also runs inside open transactions (LAB-3740).
    candidateSummarySourceChanged(this.eventEmitter, { memberUid: uid });
    // Stamped here, not in `updateMemberByUid`, which jobs, MCP tools and internal routes also call (LAB-3506).
    await this.profileActivity.memberEdited(uid, req.userEmail);
    return updated;
  }

  /**
   * Retrieves a member's preference settings by UID.
   *
   * @param uid - UID of the member whose preferences will be fetched
   * @returns Member's preferences
   */
  @Api(server.route.getMemberPreferences)
  @UseGuards(AuthGuard)
  @NoCache()
  async getPreferences(@Param('uid') uid) {
    return await this.membersService.getPreferences(uid);
  }

  /**
   * Reads a member's one-time UI callout dismissals.
   *
   * `AuthGuard` already restricts `:uid` to the caller themselves or a
   * directory admin, so no further ownership check is needed here.
   *
   * `@NoCache()` for the same reason `getPreferences` carries it: this is
   * per-member state that must not be served from a shared cache.
   *
   * @param uid - UID of the member whose flags will be fetched
   * @returns Flat map of callout key to `true`; `{}` when none are set
   */
  @Api(server.route.getMemberUiFlags)
  @UseGuards(AuthGuard)
  @NoCache()
  async getUiFlags(@Param('uid') uid) {
    return await this.membersService.getUiFlags(uid);
  }

  /**
   * Merges one-time UI callout dismissals into a member's existing set.
   *
   * The body is validated here rather than left to the contract: `@Api` does
   * not enforce the declared body schema (see `updateOwnRole` above, which
   * hand-checks its own), so relying on it would make the shape guards
   * decorative.
   *
   * Shape only — there is no key allowlist, so adding a fourth callout stays a
   * frontend-only change.
   *
   * @param uid - UID of the member whose flags will be set
   * @param body - Flat map of callout key to `true`
   * @returns The member's full set of flags after the merge
   */
  @Api(server.route.setMemberUiFlags)
  @UseGuards(AuthGuard)
  async setUiFlags(@Param('uid') uid, @Body() body) {
    const parsed = UiFlagsPatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Invalid UI flags payload');
    }
    return await this.membersService.setUiFlags(uid, parsed.data);
  }

  /**
   * Sends an OTP for email change to the new email provided by the member.
   *
   * @param sendOtpRequest - Request DTO containing the new email
   * @param req - HTTP request object containing user email
   * @returns Response indicating success of OTP sending
   */
  @Api(server.route.sendOtpForEmailChange)
  @UseGuards(UserAccessTokenValidateGuard)
  @UsePipes(ZodValidationPipe)
  async sendOtpForEmailChange(@Body() sendOtpRequest: SendEmailOtpRequestDto, @Req() req) {
    const oldEmailId = req.userEmail;
    if (sendOtpRequest.newEmail.toLowerCase().trim() === oldEmailId.toLowerCase().trim()) {
      throw new BadRequestException('New email cannot be same as old email');
    }
    let isMemberAvailable = await this.membersService.isMemberExistForEmailId(oldEmailId);
    if (!isMemberAvailable) {
      throw new ForbiddenException('Your email seems to have been updated recently. Please login and try again');
    }
    isMemberAvailable = await this.membersService.isMemberExistForEmailId(sendOtpRequest.newEmail);
    if (isMemberAvailable) {
      throw new BadRequestException('Above email id is already used. Please try again with different email id.');
    }
    return await this.membersService.sendOtpForEmailChange(sendOtpRequest.newEmail);
  }

  /**
   * Updates a member's email address to a new one.
   *
   * @param changeEmailRequest - Request DTO containing the new email address
   * @param req - HTTP request object containing user email
   * @returns Updated member data with new email
   */
  @Api(server.route.updateMemberEmail)
  @UseGuards(UserAccessTokenValidateGuard)
  @UsePipes(ZodValidationPipe)
  async updateMemberEmail(@Body() changeEmailRequest: ChangeEmailRequestDto, @Req() req) {
    const memberInfo = await this.membersService.findMemberByEmail(req.userEmail);
    if (!memberInfo || !memberInfo.externalId) {
      throw new ForbiddenException('Please login again and try');
    }
    this.auditMemberUpdate('updateMemberEmail', req.userEmail, memberInfo.uid);
    return await this.membersService.updateMemberEmail(changeEmailRequest.newEmail, req.userEmail, memberInfo);
  }

  /**
   * Retrieves GitHub projects associated with the member identified by UID.
   *
   * @param uid - UID of the member whose GitHub projects will be fetched
   * @returns Array of GitHub projects associated with the member
   */
  @Api(server.route.getMemberGitHubProjects)
  async getGitProjects(@Param('uid') uid) {
    return await this.membersService.getGitProjects(uid);
  }

  /**
   * Advanced member search with filtering by office hours, topics, and roles.
   *
   * @param request - HTTP request object containing query parameters
   * @returns Paginated search results with members and metadata
   */
  @Api(server.route.searchMembers)
  @ApiQueryFromZod(MemberFilterQueryParams.optional())
  @UseGuards(OptionalUserTokenCheckGuard)
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @NoCache()
  // @QueryCache()
  // @CacheTTL(1) // 5 minutes
  async searchMembers(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof MemberFilterQueryParams>;
    const result = await this.membersService.searchMembers(params || {});
    const isAuthenticated = isRequestAuthenticated(request as any);
    if (!result?.members) {
      return result;
    }
    const members = sanitizeMembersContactsForViewer(result.members, isAuthenticated);
    const viewerEmail = (request as Request & { userEmail?: string }).userEmail;
    return { ...result, members: await this.jobAspirantFlags.flagForViewer(members, viewerEmail) };
  }

  @Api(server.route.searchMembersStats)
  @ApiQueryFromZod(MemberFilterQueryParams.optional())
  @UseGuards(OptionalUserTokenCheckGuard)
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @NoCache()
  async searchMembersStats(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof MemberFilterQueryParams>;
    return this.membersService.searchMembersStats(params || {});
  }

  @Api(server.route.searchMembersResearchFocusAreas)
  @ApiQueryFromZod(MemberFilterQueryParams.optional())
  @UseGuards(OptionalUserTokenCheckGuard)
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @NoCache()
  async searchMembersResearchFocusAreas(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof MemberFilterQueryParams>;
    return this.membersService.searchMembersResearchFocusAreas(params || {});
  }

  /**
   * Autocomplete topics from skills, experiences, office hours interests and help.
   *
   * @param request - HTTP request object containing query parameters
   * @returns Paginated autocomplete results with counts
   */
  @Api(server.route.autocompleteTopics)
  @ApiQueryFromZod(AutocompleteQueryParams.optional())
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @QueryCache()
  @CacheTTL(7200) // 2 hours
  async autocompleteTopics(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof AutocompleteQueryParams>;
    const { q, page, limit, hasOfficeHours } = params || {};
    return await this.membersService.autocompleteTopics(q || '', page, limit, hasOfficeHours);
  }

  /**
   * Autocomplete roles from team member roles.
   *
   * @param request - HTTP request object containing query parameters
   * @returns Paginated autocomplete results with counts
   */
  @Api(server.route.autocompleteRoles)
  @ApiQueryFromZod(AutocompleteQueryParams.optional())
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @QueryCache()
  @CacheTTL(7200) // 2 hours
  async autocompleteRoles(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof AutocompleteQueryParams>;
    const { q, page, limit, hasOfficeHours } = params || {};
    return await this.membersService.autocompleteRoles(q || '', page, limit, hasOfficeHours);
  }

  /**
   * Autocomplete investor types for member search.
   *
   * @param request - HTTP request object containing query parameters
   * @returns Investor types with their counts
   */
  @Api(server.route.autocompleteInvestorTypes)
  @ApiQueryFromZod(AutocompleteQueryParams.optional())
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @QueryCache()
  @CacheTTL(7200) // 2 hours
  async autocompleteInvestorTypes(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof AutocompleteQueryParams>;
    const { hasOfficeHours } = params || {};
    return await this.membersService.getInvestorTypeCounts(hasOfficeHours);
  }

  @Api(server.route.deleteMemberImage)
  @UseGuards(UserTokenValidation)
  async deleteMemberImage(@Param('uid') uid: string, @Req() req) {
    const requestor = await this.membersService.findMemberByEmail(req.userEmail);
    if (!requestor.isDirectoryAdmin && uid !== requestor.uid) {
      throw new ForbiddenException(`Member isn't authorized to delete this member's image`);
    }
    const result = await this.membersService.deleteMemberImage(uid);
    await this.profileActivity.memberEdited(uid, req.userEmail);
    return result;
  }

  /**
   * Retrieves member details by externalId.
   *
   * @param externalId - External ID of the member to fetch
   * @returns Member details with related data
   */
  @Api(server.route.getMemberByExternalId)
  @UseGuards(OptionalUserTokenCheckGuard)
  @UseInterceptors(IsVerifiedMemberInterceptor)
  @NoCache()
  async getMemberByExternalId(@Req() request: Request, @Param('externalId') externalId: string) {
    const member = await this.membersService.findByExternalId(externalId);

    if (!member) {
      this.logger.error(`Member not found: externalId=${externalId}`);
      throw new NotFoundException('Member not found');
    }

    return this.withViewerGatedFields(
      sanitizeMemberContactsForViewer(member, isRequestAuthenticated(request as any)),
      request as Request & { userEmail?: string },
      member.uid
    );
  }

  /**
   * Retrieves members in bulk by UIDs or external IDs.
   * This endpoint allows fetching multiple member records efficiently.
   *
   * @param body - Request body containing arrays of member UIDs and/or external IDs
   * @returns Array of member records with selected fields
   */
  @Api(server.route.getMembersBulk)
  @UseGuards(ServiceAuthGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async getMembersBulk(@Body() body: MembersForNodebbRequestDto) {
    const { memberIds, externalIds } = body;

    if (!memberIds?.length && !externalIds?.length) {
      throw new BadRequestException('Either memberIds or externalIds must be provided');
    }

    return await this.membersService.findMembersBulk(memberIds, externalIds);
  }

  /**
   * Creates or updates the investor profile for the authenticated member.
   * Only L5 and L6 members can manage their investor profile.
   *
   * @param uid - UID of the member
   * @param body - Request body containing investor profile data
   * @param req - HTTP request object containing user information
   * @returns The created/updated investor profile
   */
  @Api(server.route.createOrUpdateInvestorProfile)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async createOrUpdateInvestorProfile(@Param('uid') uid: string, @Body() body, @Req() req) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member || (!member.isDirectoryAdmin && member.uid !== uid)) {
      throw new ForbiddenException('You can only manage your own investor profile');
    }

    const profile = await this.investorProfileService.createOrUpdateInvestorProfile(uid, body.investorProfile);
    await this.profileActivity.memberEdited(uid, req.userEmail);
    return profile;
  }

  /**
   * Retrieves the investor profile for the authenticated member.
   *
   * @param uid - UID of the member
   * @param req - HTTP request object containing user information
   * @returns The investor profile or null if not found
   */
  @Api(server.route.getInvestorProfile)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getInvestorProfile(@Param('uid') uid: string, @Req() req) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member || (!member.isDirectoryAdmin && member.uid !== uid)) {
      throw new ForbiddenException('You can only view your own investor profile');
    }

    return await this.investorProfileService.getInvestorProfile(uid);
  }

  /**
   * Updates a member's investor setting.
   * Only changes the isInvestor flag.
   * Available for L2-L6 users.
   *
   * @param uid - UID of the member
   * @param body - Request body containing isInvestor boolean
   * @param req - HTTP request object containing user information
   * @returns The updated investor setting
   */
  @Api(server.route.updateMemberInvestorSetting)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async updateMemberInvestorSetting(
    @Param('uid') uid: string,
    @Body() body: UpdateMemberInvestorSettingRequestDto,
    @Req() req
  ) {
    this.auditMemberUpdate('updateMemberInvestorSetting', req.userEmail, uid);
    const member = await this.membersService.findMemberByEmail(req.userEmail);

    if (!member) {
      throw new NotFoundException(`Member not found for ${req.userEmail}`);
    }

    // Check if a member has permission to update this setting
    if (member.uid !== uid) {
      throw new ForbiddenException('You can only update your own investor setting');
    }

    if (member.memberApproval?.state === 'REJECTED') {
      throw new ForbiddenException('Your application to join the Protocol Labs network was not approved');
    }

    return await this.membersService.updateMemberInvestorSetting(uid, body.isInvestor);
  }

  /**
   * Gets a member's investor settings.
   *
   * @param uid - UID of the member
   * @param req - HTTP request object containing user information
   * @returns The member's investor setting
   */
  @Api(server.route.getMemberInvestorSetting)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getMemberInvestorSetting(@Param('uid') uid: string, @Req() req) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);

    if (!member) {
      throw new NotFoundException(`Member not found for ${req.userEmail}`);
    }

    // Check if a member has permission to view this setting
    if (!member.isDirectoryAdmin && member.uid !== uid) {
      throw new ForbiddenException('You can only view your own investor setting');
    }

    return await this.membersService.getMemberInvestorSetting(uid);
  }

  private async withViewerGatedFields<T extends Record<string, unknown>>(
    member: T,
    request: Request & { userEmail?: string },
    memberUid: string
  ): Promise<T> {
    const email = request.userEmail;
    const requestor = email ? await this.membersService.findMemberByEmail(email) : null;
    const canSee = !!requestor && (requestor.uid === memberUid || requestor.isDirectoryAdmin === true);
    const isServiceAccount = (member as { isServiceAccount?: boolean }).isServiceAccount === true;
    if (isServiceAccount && !canSee) {
      throw new NotFoundException('Member not found');
    }
    // Hidden event rows are for the member only, not for admins (LAB-3215).
    const isOwner = !!requestor && requestor.uid === memberUid;
    const visible = presentAdminOnlyMemberFieldsForViewer(member, canSee);
    if (!visible) {
      throw new NotFoundException('Member not found');
    }
    return presentEventGuestsForViewer(
      presentEmailForViewer(presentJobSearchStatusForViewer({ ...visible }, canSee), canSee),
      isOwner
    );
  }

  /**
   * One searchable line per member-update attempt, written before the access
   * checks so refused attempts are recorded too.
   */
  private auditMemberUpdate(action: string, requestorEmail: string, targetUid: string) {
    this.logger.info(`Member update audit - action=${action} requestor=${requestorEmail} target=${targetUid}`);
  }
}
