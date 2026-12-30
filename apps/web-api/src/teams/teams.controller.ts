/* eslint-disable prettier/prettier */
import {
  BadRequestException,
  Body,
  CacheTTL,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
  UsePipes,
} from '@nestjs/common';
import { ApiNotFoundResponse, ApiParam } from '@nestjs/swagger';
import { Api, ApiDecorator, initNestServer, TsRest } from '@ts-rest/nest';
import { Request } from 'express';
import { z } from 'zod';
import { apiTeam } from 'libs/contracts/src/lib/contract-team';
import {
  ResponseTeamWithRelationsSchema,
  TeamDetailQueryParams,
  TeamFilterQueryParams,
  TeamQueryParams,
} from 'libs/contracts/src/schema';
import { ApiQueryFromZod } from '../decorators/api-query-from-zod';
import { ApiOkResponseFromZod } from '../decorators/api-response-from-zod';
import { NOT_FOUND_GLOBAL_RESPONSE_SCHEMA } from '../utils/constants';
import { PrismaQueryBuilder } from '../utils/prisma-query-builder';
import { ENABLED_RETRIEVAL_PROFILE } from '../utils/prisma-query-builder/profile/defaults';
import { prismaQueryableFieldsFromZod } from '../utils/prisma-queryable-fields-from-zod';
import { TeamsService } from './teams.service';
import { FollowsService } from '../follows/follows.service';
import { TeamEnrichmentService } from '../team-enrichment/team-enrichment.service';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { ParticipantsReqValidationPipe } from '../pipes/participant-request-validation.pipe';
import { MembersService } from '../members/members.service';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { TeamMembershipSourceReadAuthGuard } from '../guards/admin-auth.guard';
import { QueryCache } from '../decorators/query-cache.decorator';
import { UpdateTeamAccessLevelDto } from './dto/teams.dto';
import { ParticipantsRequest } from './dto/members.dto';
import { sanitizeMemberContactsForViewer } from '../members/member-contact-sanitizer';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';

const server = initNestServer(apiTeam);
type RouteShape = typeof server.routeShapes;
@Controller()
export class TeamsController {
  constructor(
    private readonly teamsService: TeamsService,
    private readonly membersService: MembersService,
    private readonly teamEnrichmentService: TeamEnrichmentService,
    private readonly followsService: FollowsService,
    private readonly profileActivity: ProfileActivityService
  ) {}

  @Api(server.route.teamFilters)
  @ApiQueryFromZod(TeamQueryParams)
  @QueryCache()
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async getTeamFilters(@Req() request) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseTeamWithRelationsSchema);
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(request.query);
    const { focusAreas, communityAffiliations, isHost }: any = request.query;
    if (isHost) {
      //Remove isHost from the default query since it is to be added in eventGuest.
      delete builtQuery.where?.isHost;
    }
    builtQuery.where = {
      AND: [
        builtQuery.where ? builtQuery.where : {},
        this.teamsService.buildFocusAreaFilters(focusAreas),
        this.teamsService.buildCommunityAffiliationFilters(communityAffiliations),
        this.teamsService.buildRecentTeamsFilter(request.query),
        this.teamsService.buildParticipationTypeFilter(request.query),
        this.teamsService.buildAskTagFilter(request.query),
      ],
    };
    return await this.teamsService.getTeamFilters(builtQuery, request?.userEmail || null);
  }

  // Declared before `getTeam` so `crawl-index` isn't taken for a team uid.
  @Api(server.route.getTeamCrawlIndex)
  @NoCache()
  async getTeamCrawlIndex() {
    return this.teamsService.listCrawlIndex();
  }

  @Api(server.route.getTeams)
  @ApiQueryFromZod(TeamQueryParams)
  @ApiOkResponseFromZod(ResponseTeamWithRelationsSchema.array())
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async findAll(@Req() request: Request) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseTeamWithRelationsSchema);
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(request.query);
    const { focusAreas, communityAffiliations, isHost, isSponsor }: any = request.query;
    if (isHost || isSponsor) {
      //Remove isHost from the default query since it is to be added in eventGuest.
      delete builtQuery.where?.isHost;
      delete builtQuery.where?.isSponsor;
    }
    // Status filtering (active/inactive/all) is admin-gated below, so discard whatever
    // the generic query builder derived from a raw `status` query param.
    delete builtQuery.where?.status;
    const statusFilter = await this.resolveTeamStatusFilter(request);
    builtQuery.where = {
      AND: [
        builtQuery.where ? builtQuery.where : {},
        this.teamsService.buildFocusAreaFilters(focusAreas),
        this.teamsService.buildCommunityAffiliationFilters(communityAffiliations),
        this.teamsService.buildRecentTeamsFilter(request.query),
        this.teamsService.buildParticipationTypeFilter(request.query),
        this.teamsService.buildAskTagFilter(request.query),
        // Support BOTH legacy `tiers` and new `priorities`.
        (() => {
          const tierWhere = this.teamsService.buildTierFilter(request.query['tiers'] as string);
          const priorityWhere = this.teamsService.buildPriorityFilter(request.query['priorities'] as string);
          if (Object.keys(tierWhere).length && Object.keys(priorityWhere).length) {
            return { OR: [tierWhere, priorityWhere] };
          }
          return Object.keys(priorityWhere).length ? priorityWhere : tierWhere;
        })(),
      ],
    };
    // Check for the office hours blank when OH not null is passed
    if (request.query['officeHours__not'] === 'null') {
      builtQuery.where.AND.push({
        officeHours: {
          not: '',
        },
      });
    }

    //when "default" is passed as a parameter to orderBy, teams with asks will appear at the beginning of the list.
    const orderByQuery: any = request.query.orderBy;
    if (orderByQuery && orderByQuery.includes('default')) {
      let order: any = [
        {
          asks: {
            _count: 'desc',
          },
        },
      ];
      const queryOrderBy: any = builtQuery.orderBy;
      if (builtQuery.orderBy) {
        order = [...order, ...queryOrderBy];
      }
      builtQuery.orderBy = order;
    }

    if (builtQuery.select) {
      builtQuery.select.investorProfile = true;
      builtQuery.select.logo = { select: { url: true } };
    } else if (builtQuery.include) {
      builtQuery.include.investorProfile = true;
      builtQuery.include.logo = { select: { url: true } };
    } else {
      builtQuery.include = { investorProfile: true, logo: { select: { url: true } } };
    }

    const result = await this.teamsService.findAll(builtQuery, statusFilter);
    // Stamp `isFollowed` per team for the authenticated caller (false for all
    // when anonymous). Optional auth via OptionalUserTokenCheckGuard keeps this public.
    await this.stampIsFollowed(result.teams, request['userEmail']);
    if (!request['userEmail']) {
      for (const team of result.teams as any[]) {
        const roles = team?.teamMemberRoles;
        if (Array.isArray(roles)) {
          for (const role of roles) {
            if (role?.member) {
              role.member = sanitizeMemberContactsForViewer(role.member, false);
            }
          }
        }
      }
    }
    return result;
  }

  /**
   * Adds an `isFollowed` boolean to each team in a list for the current member.
   * Resolves the member's followed-team set once (no per-row query) and defaults
   * every team to `false` when the request is anonymous.
   */
  private async stampIsFollowed(teams: any[], userEmail?: string): Promise<void> {
    if (!Array.isArray(teams) || teams.length === 0) {
      return;
    }
    let followed = new Set<string>();
    if (userEmail) {
      const member = await this.membersService.findMemberByEmail(userEmail);
      if (member) {
        followed = await this.followsService.getFollowedTeamUids(member.uid);
      }
    }
    for (const team of teams) {
      team.isFollowed = team?.uid ? followed.has(team.uid) : false;
    }
  }

  /**
   * Resolves the effective team status filter for GET /v1/teams and GET /v1/teams-search.
   * Only a Directory Admin may request INACTIVE or ALL; everyone else is
   * always scoped to active teams, regardless of what `status` was passed.
   */
  private async resolveTeamStatusFilter(request: Request): Promise<'ACTIVE' | 'INACTIVE' | 'ALL'> {
    const userEmail = request['userEmail'];
    if (!userEmail) {
      return 'ACTIVE';
    }
    const requestor = await this.membersService.findMemberByEmail(userEmail);
    if (!requestor || !this.membersService.checkIfAdminUser(requestor)) {
      return 'ACTIVE';
    }
    const rawStatus = typeof request.query.status === 'string' ? request.query.status.toUpperCase() : undefined;
    return rawStatus === 'ALL' || rawStatus === 'INACTIVE' ? rawStatus : 'ACTIVE';
  }

  @Api(server.route.getTeam)
  @ApiParam({ name: 'uid', type: 'string' })
  @ApiOkResponseFromZod(ResponseTeamWithRelationsSchema)
  @ApiNotFoundResponse(NOT_FOUND_GLOBAL_RESPONSE_SCHEMA)
  @ApiQueryFromZod(TeamDetailQueryParams)
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async findOne(@Req() request, @ApiDecorator() { params: { uid } }: RouteShape['getTeam']) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseTeamWithRelationsSchema);
    const builder = new PrismaQueryBuilder(queryableFields, ENABLED_RETRIEVAL_PROFILE);
    const builtQuery = builder.build(request.query);
    const team = await this.teamsService.findTeamByUid(uid, request.userEmail, builtQuery);
    await this.stampIsFollowed([team], request['userEmail']);
    return sanitizeMemberContactsForViewer(team, Boolean(request['userEmail']));
  }

  @Api(server.route.modifyTeam)
  @UseGuards(UserTokenValidation)
  @UsePipes(new ParticipantsReqValidationPipe())
  async updateOne(@Param('uid') teamUid, @Body() body, @Req() req) {
    // The pipe checks a body by its own `participantType`: with another type it is not checked as a team.
    if (body?.participantType !== 'TEAM') {
      throw new BadRequestException('participantType must be TEAM');
    }
    await this.teamsService.validateRequestor(req.userEmail, teamUid);
    const updated = await this.teamsService.updateTeamFromParticipantsRequest(teamUid, body, req.userEmail);
    // LAB-3506: a signed-in member edited the team through the app.
    await this.profileActivity.teamEdited(teamUid, req.userEmail);
    return updated;
  }

  /* Allows a team member to self-update their role within a team.
    - Any authenticated user: can upsert their TeamMemberRole (role, investmentTeam).
    - Team lead or team admin: can also update team.isFund and team investor profile.*/
  @Patch('v1/teams/:uid/profile-update')
  @UseGuards(UserTokenValidation)
  @NoCache()
  async memberSelfUpdate(@Param('uid') teamUid: string, @Body() body: any, @Req() req: Request) {
    const updated = await this.teamsService.updateTeamMemberRoleAndInvestorProfile(teamUid, body, req['userEmail']);
    await this.profileActivity.teamEdited(teamUid, req['userEmail']);
    return updated;
  }

  /**
   * Soft deletes a team by marking it as L0 (inactive).
   * Only users with a DIRECTORY_ADMIN role can delete teams.
   * L0 teams are not visible in queries.
   */
  @TsRest(server.route.deleteTeam)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async deleteTeam(@Param('uid') teamUid: string, @Req() req: Request) {
    const userEmail = req['userEmail'];
    const requestor = await this.membersService.findMemberByEmail(userEmail);

    if (!requestor) {
      throw new ForbiddenException(`Member with email ${userEmail} not found`);
    }

    const isDirectoryAdmin = this.membersService.checkIfAdminUser(requestor);

    if (!isDirectoryAdmin) {
      throw new ForbiddenException(`Member with email ${userEmail} isn't admin to delete the team`);
    }

    return this.teamsService.softDeleteTeam(teamUid);
  }

  /**
   * Advanced team search with filtering by isFund, typicalCheckSize range, and investmentFocus.
   *
   * @param request - HTTP request object containing query parameters
   * @returns Paginated search results with teams and metadata
   */
  @TsRest(server.route.searchTeams)
  @ApiQueryFromZod(TeamFilterQueryParams.optional())
  @QueryCache()
  @CacheTTL(60)
  @UseGuards(OptionalUserTokenCheckGuard)
  async searchTeams(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof TeamFilterQueryParams>;
    const result = await this.teamsService.searchTeams(params || {}, await this.teamSearchOptions(request));
    await this.stampIsFollowed(result.teams, request['userEmail']);
    return result;
  }

  /**
   * Counts for the team set `GET /v1/teams-search` lists with the same params and viewer.
   */
  @TsRest(server.route.searchTeamsStats)
  @ApiQueryFromZod(TeamFilterQueryParams.optional())
  @QueryCache()
  @CacheTTL(60)
  @UseGuards(OptionalUserTokenCheckGuard)
  async searchTeamsStats(@Req() request: Request) {
    const params = request.query as unknown as z.infer<typeof TeamFilterQueryParams>;
    return this.teamsService.searchTeamsStats(params || {}, await this.teamSearchOptions(request));
  }

  private async teamSearchOptions(request: Request) {
    const params = request.query as unknown as z.infer<typeof TeamFilterQueryParams>;
    const followingOnly = params?.followingOnly === true || (params as any)?.followingOnly === 'true';

    let followedTeamUids: string[] | undefined;
    if (request['userEmail']) {
      const member = await this.membersService.findMemberByEmail(request['userEmail']);
      if (member) {
        followedTeamUids = Array.from(await this.followsService.getFollowedTeamUids(member.uid));
      }
    }

    const restrictToTeamUids = followingOnly ? followedTeamUids ?? [] : undefined;
    const statusFilter = await this.resolveTeamStatusFilter(request);
    return { restrictToTeamUids, followedTeamUids, statusFilter };
  }

  /**
   * Admin: update access level of a team.
   *
   * PATCH /teams/:uid/access-level
   * body: { accessLevel: "L0" | "L1" | ... }
   */
  @Patch('v1/teams/:uid/access-level')
  @UseGuards(AdminAuthGuard)
  @NoCache()
  async updateTeamAccessLevel(@Param('uid') uid: string, @Body() body: UpdateTeamAccessLevelDto) {
    return await this.teamsService.updateAccessLevel(uid, body.accessLevel);
  }

  /**
   * Back-office: list teams.
   * GET /teams?includeL0=true|false
   */
  @Get('v1/admin/teams')
  @UseGuards(TeamMembershipSourceReadAuthGuard)
  @NoCache()
  async getTeams() {
    const teams = await this.teamsService.findAllForAdmin();
    return { teams };
  }

  @Patch('v1/teams/:uid/enrichment-review')
  @UseGuards(UserTokenValidation)
  @NoCache()
  async reviewEnrichment(
    @Param('uid') uid: string,
    @Body() body: { status: 'Reviewed' | 'Approved' },
    @Req() req: Request
  ) {
    if (!body.status || !['Reviewed', 'Approved'].includes(body.status)) {
      throw new BadRequestException('status must be "Reviewed" or "Approved"');
    }

    const userEmail = req['userEmail'];
    const member = await this.membersService.findMemberByEmail(userEmail);

    if (!(await this.teamsService.hasTeamRight(uid, member.uid, 'editTeam'))) {
      throw new ForbiddenException('Only team leads and team admins can review enrichment');
    }

    await this.teamEnrichmentService.reviewEnrichment(uid, body.status, userEmail);
    return { success: true };
  }
}
