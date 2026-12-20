import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
  UsePipes,
} from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { Api, ApiDecorator, initNestServer } from '@ts-rest/nest';
import { Request, Response } from 'express';
import { apiEvents } from 'libs/contracts/src/lib/contract-pl-events';
import {
  CreatePLEventGuestSchemaDto,
  CreatePLEventSchemaDto,
  DeletePLEventGuestsSchemaDto,
  PLEventGuestQuerySchema,
  PLEventLocationQueryParams,
  PLEventQueryParams,
  PLEventAggregatedDataQueryParams,
  ResponsePLEventLocationWithRelationsSchema,
  ResponsePLEventSchemaWithRelationsSchema,
  ResponseUpcomingEvents,
  UpdatePLEventGuestSchemaDto,
  UpdatePLEventLocationSchemaDto,
  UpdateIRLAggregatedPriorityDto,
} from 'libs/contracts/src/schema';
import { SyncPLEventsBodySchema } from 'libs/contracts/src/schema/pl-event-details';
import { ApiQueryFromZod } from '../decorators/api-query-from-zod';
import { ApiOkResponseFromZod } from '../decorators/api-response-from-zod';
import { PLEventsService } from './pl-events.service';
import { PLEventSyncService } from './pl-event-sync.service';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { UserAuthValidateGuard } from '../guards/user-auth-validate.guard';
import { ZodValidationPipe } from 'nestjs-zod';
import { PrismaQueryBuilder } from '../utils/prisma-query-builder';
import { prismaQueryableFieldsFromZod } from '../utils/prisma-queryable-fields-from-zod';
import { NoCache } from '../decorators/no-cache.decorator';
import { parseUpcomingEventsQuery } from './upcoming-events-query';
import { parseEventListQuery } from './pl-event-list';
import { MembersService } from '../members/members.service';
import { PLEventLocationsService } from './pl-event-locations.service';
import { PLEventGuestsService } from './pl-event-guests.service';
import { isEmpty } from 'lodash';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { InternalAuthGuard } from '../guards/auth.guard';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { sanitizeMemberContactsForViewer } from '../members/member-contact-sanitizer';
import { TeamsService } from '../teams/teams.service';
import { presentAggregatedData } from './pl-event-aggregated-data';
import { RbacGuard } from '../rbac/rbac.guard';
import { RequirePermissions } from '../rbac/rbac.decorator';
import { RBAC_PERMISSION_CODES } from '../rbac/rbac.constants';
import { ADMIN_PERMISSIONS, IRL_GATHERINGS_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import {
  DeletePLEventGuestsSchema,
  UpdateMyEventVisibilitySchema,
  UpdateMyGuestPlansSchema,
} from 'libs/contracts/src/schema/pl-event-attendance';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';

/** `@Api` and the zod DTOs don't validate bodies here, so the LAB-3213 routes parse their own (400 before any write). */
function parseBody<T>(schema: { safeParse: (input: unknown) => any }, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues);
  }
  return parsed.data as T;
}

const server = initNestServer(apiEvents);
type RouteShape = typeof server.routeShapes;

@Controller()
export class PLEventsController {
  constructor(
    private readonly memberService: MembersService,
    private readonly eventService: PLEventsService,
    private readonly eventLocationService: PLEventLocationsService,
    private readonly eventGuestService: PLEventGuestsService,
    private readonly eventSyncService: PLEventSyncService,
    private readonly teamService: TeamsService,
    private readonly profileActivity: ProfileActivityService
  ) {}

  /**
   * This method creates a new event associated with a specific location.
   *
   * @param locationUid The unique identifier (UID) of the location where the event will be created.
   * @param body The event creation payload containing the required event details, such as name, type, description,
   *             startDate, endDate, resources, and locationUid.
   * @returns The newly created event object with details such as name, type, start and end dates, and location.
   */
  @Api(server.route.createPLEventByLocation)
  @UseGuards(AdminAuthGuard)
  async createPLEventByLocation(@Param('uid') locationUid: string, @Body() body: CreatePLEventSchemaDto) {
    const event = { ...body };
    const requestor = await this.memberService.findMemberByRole();
    return await this.eventService.createPLEvent(event);
  }

  @Api(server.route.getPLEventGuestsByLocation)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async findPLEventGuestsByLocation(@Req() request: Request, @Param('uid') locationUid: string) {
    const member = request['userEmail'] ? await this.memberService.findMemberByEmail(request['userEmail']) : null;
    return await this.eventGuestService.getPLEventGuestsByLocationAndType(locationUid, request.query, member);
  }

  @Api(server.route.getPLEventBySlug)
  @ApiParam({ name: 'slug', type: 'string' })
  @ApiOkResponseFromZod(ResponsePLEventSchemaWithRelationsSchema)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async findOne(@ApiDecorator() { params: { slug } }: RouteShape['getPLEventBySlug'], @Req() request: Request) {
    const queryableFields = prismaQueryableFieldsFromZod(PLEventGuestQuerySchema);
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(request.query);
    if (request.query.searchBy) {
      delete builtQuery.where?.searchBy;
      builtQuery.where = {
        AND: [builtQuery.where, this.eventService.buildSearchFilter(request.query)],
      };
    }
    const event = await this.eventService.getPLEventBySlug(slug, builtQuery, request['isUserLoggedIn']);
    if (!event) {
      throw new NotFoundException(`Event not found with slug: ${slug}.`);
    }
    return event;
  }

  @Api(server.route.createPLEventGuestByLocation)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation, RbacGuard)
  @RequirePermissions({ anyOf: [RBAC_PERMISSION_CODES.IRLG_GOING_WRITE, ADMIN_PERMISSIONS.DIRECTORY_FULL] })
  async createPLEventGuestByLocation(
    @Param('uid') locationUid,
    @Body() body: CreatePLEventGuestSchemaDto,
    @Req() request
  ): Promise<any> {
    const userEmail = request['userEmail'];
    const { type } = request.query;
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    const result =
      (await this.memberService.isMemberPartOfTeams(member, [body.teamUid ?? ''])) ||
      (await this.memberService.checkIfAdminUser(member));
    if (!result && !isEmpty(body.teamUid)) {
      throw new ForbiddenException(`Member with email ${userEmail} is not part of
        team with uid ${body.teamUid} or isn't admin.`);
    }
    const location = await this.eventLocationService.getPLEventLocationByUid(locationUid);
    if (
      !this.memberService.checkIfAdminUser(member) &&
      body.events?.length &&
      !this.eventGuestService.checkIfEventsAreUpcoming(location.upcomingEvents, body.events)
    ) {
      throw new ForbiddenException(`Member with email ${userEmail} isn't admin to access past events or future events`);
    }
    const created = await this.eventGuestService.createPLEventGuestByLocation(
      body,
      member,
      locationUid,
      userEmail,
      location,
      'CREATE',
      undefined,
      type
    );
    // LAB-3506: an IRL guest add that carries a team counts as a team update (F1's "events you're going to").
    await this.profileActivity.teamEdited(body.teamUid, userEmail);
    return created;
  }

  @Api(server.route.modifyPLEventGuestByLocation)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation, RbacGuard)
  @RequirePermissions({ anyOf: [RBAC_PERMISSION_CODES.IRLG_GOING_WRITE, ADMIN_PERMISSIONS.DIRECTORY_FULL] })
  async modifyPLEventGuestByLocation(
    @Param('uid') locationUid,
    @Param('guestUid') guestUid,
    @Body() body: UpdatePLEventGuestSchemaDto,
    @Req() request
  ) {
    const userEmail = request['userEmail'];
    const { type } = request.query;
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    const result =
      (await this.memberService.isMemberPartOfTeams(member, [body.teamUid ?? ''])) ||
      (await this.memberService.checkIfAdminUser(member));
    if (!result && !isEmpty(body.teamUid)) {
      throw new ForbiddenException(
        `Member with email ${userEmail} is not part of team with uid ${body.teamUid} or isn't admin`
      );
    }
    const location = await this.eventLocationService.getPLEventLocationByUid(locationUid);
    if (!this.memberService.checkIfAdminUser(member) && guestUid != member.uid) {
      throw new ForbiddenException(`Member with email ${userEmail} isn't admin to access past events or future events`);
    }
    return await this.eventGuestService.modifyPLEventGuestByLocation(
      body,
      location,
      member,
      request['userEmail'],
      type
    );
  }

  @Api(server.route.deletePLEventGuestsByLocation)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation, RbacGuard)
  @RequirePermissions({ anyOf: [RBAC_PERMISSION_CODES.IRLG_GOING_WRITE, ADMIN_PERMISSIONS.DIRECTORY_FULL] })
  async deletePLEventGuestsByLocation(
    @Param('uid') locationUid,
    @Body() rawBody: DeletePLEventGuestsSchemaDto,
    @Req() request
  ) {
    // A body without `events` used to delete every row of the member at the gathering (LAB-3213).
    const body = parseBody<DeletePLEventGuestsSchemaDto>(DeletePLEventGuestsSchema, rawBody);
    const userEmail = request['userEmail'];
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    const isAdmin = await this.memberService.checkIfAdminUser(member);
    const hasForeignEntry = (body.membersAndEvents ?? []).some((entry) => entry?.memberUid !== member.uid);
    if (!isAdmin && hasForeignEntry) {
      throw new ForbiddenException(
        `Member with email ${userEmail} is not authorized to delete guests for other members`
      );
    }
    return await this.eventGuestService.deletePLEventGuests(locationUid, body.membersAndEvents);
  }

  @Api(server.route.updateMyGuestPlansByLocation)
  @UseGuards(UserTokenValidation, RbacGuard)
  @RequirePermissions({ anyOf: [RBAC_PERMISSION_CODES.IRLG_GOING_WRITE, ADMIN_PERMISSIONS.DIRECTORY_FULL] })
  async updateMyGuestPlansByLocation(@Param('uid') locationUid: string, @Body() rawBody: unknown, @Req() request) {
    const body = parseBody<any>(UpdateMyGuestPlansSchema, rawBody);
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    if (!member) {
      throw new UnauthorizedException('User not logged in');
    }
    if (body.teamUid) {
      const allowed =
        (await this.memberService.isMemberPartOfTeams(member, [body.teamUid ?? ''])) ||
        this.memberService.checkIfAdminUser(member);
      if (!allowed) {
        throw new ForbiddenException(`Member is not part of team with uid ${body.teamUid}`);
      }
    }
    const updated = await this.eventGuestService.updateMyPlansAtLocation(locationUid, member, body);
    await this.profileActivity.teamEdited(body.teamUid, request['userEmail']);
    return updated;
  }

  @Api(server.route.getPLEventsByLoggedInMember)
  @ApiQueryFromZod(PLEventQueryParams)
  @ApiOkResponseFromZod(ResponsePLEventSchemaWithRelationsSchema.array())
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getPLEventsByLoggedInMember(@Param('uid') locationUid, @Req() request) {
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    return await this.eventService.getPLEventsByMemberAndLocation(member, locationUid);
  }

  @Api(server.route.getPLEventLocations)
  @ApiQueryFromZod(PLEventLocationQueryParams)
  @ApiOkResponseFromZod(ResponsePLEventLocationWithRelationsSchema.array())
  @NoCache()
  findLocations(@Req() request: Request) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponsePLEventLocationWithRelationsSchema);
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(request.query);
    return this.eventLocationService.getPLEventLocations(builtQuery);
  }

  @Api(server.route.getPLEventTopicsByLocation)
  @UseGuards(UserAuthValidateGuard)
  findPLEventTopicsByLocation(@Req() request: Request, @Param('uid') locationUid: string) {
    const { type } = request.query;
    return this.eventGuestService.getPLEventTopicsByLocationAndType(locationUid, type as string);
  }

  @Api(server.route.getPLEventGuestByUidAndLocation)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getPLEventGuestByUidAndLocation(
    @Req() request,
    @Param('uid') locationUid: string,
    @Param('guestUid') guestUid: string
  ) {
    const { type } = request.query;
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    const memberUid = this.memberService.checkIfAdminUser(member) ? guestUid : member.uid;
    return await this.eventGuestService.getPLEventGuestByUidAndLocation(memberUid, locationUid, true, type);
  }

  @Api(server.route.syncPLEventsByLocation)
  @UseGuards(InternalAuthGuard)
  async syncPLEventsByLocation(@Body() body) {
    // @Api does not validate the body (see contract-pl-events), so it is parsed here.
    const parsed = SyncPLEventsBodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((issue) => issue.message).join('; '));
    }
    const { selectedEventUids, detailsOnly, nonApproved } = parsed.data;
    if (nonApproved) {
      return await this.eventSyncService.importNonApprovedEvents();
    }
    if (detailsOnly) {
      return await this.eventSyncService.syncEventDetailsOnly({ selectedEventUids });
    }
    return await this.eventSyncService.syncEvents({ selectedEventUids });
  }

  @Api(server.route.getAllPLEventGuests)
  @UseGuards(OptionalUserTokenCheckGuard)
  @NoCache()
  async getAllPLEventGuest(@Req() request: Request) {
    const guests = await this.eventGuestService.getAllPLEventGuest();
    if (request['userEmail']) {
      return guests;
    }
    return (guests ?? []).map((guest: any) => ({
      ...guest,
      member: guest?.member
        ? sanitizeMemberContactsForViewer({ ...guest.member, officeHours: undefined }, false)
        : guest?.member,
      info: guest?.info ? { ...guest.info, telegramId: null, officeHours: null } : guest?.info,
    }));
  }

  @Api(server.route.getPLEventGuestTopics)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getPLEventGuestTopics(@Param('uid') locationUid: string, @Param('guestUid') guestUid: string, @Req() request) {
    const userEmail = request['userEmail'];
    const requestor = await this.memberService.findMemberByEmail(userEmail);
    const isAdmin = await this.memberService.checkIfAdminUser(requestor);
    if (isAdmin || requestor.uid == guestUid) {
      return await this.eventGuestService.getGuestTopics(locationUid, guestUid);
    }
    return [];
  }

  @Api(server.route.getEventContributors)
  @NoCache()
  async getAllPLEventContributors(@Req() request: Request) {
    return await this.teamService.getAllPLEventContibutors(request.query);
  }

  @Api(server.route.getAllAggregatedData)
  @ApiQueryFromZod(PLEventAggregatedDataQueryParams)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getAllAggregatedData(@Req() request: Request) {
    const loggedInMember = request['userEmail']
      ? await this.memberService.findMemberByEmail(request['userEmail'])
      : null;
    const data = await this.eventGuestService.getAllAggregatedData(loggedInMember, request.query);
    return presentAggregatedData(data, loggedInMember);
  }

  @Api(server.route.sendEventGuestPresenceRequest)
  @UseGuards(UserTokenValidation, RbacGuard)
  @RequirePermissions({ anyOf: [RBAC_PERMISSION_CODES.IRLG_GOING_WRITE, ADMIN_PERMISSIONS.DIRECTORY_FULL] })
  async sendEventGuestPresenceRequest(@Param('uid') locationUid: string, @Body() body, @Req() request) {
    const loggedInMember = request['userEmail']
      ? await this.memberService.findMemberByEmail(request['userEmail'])
      : null;
    if (!loggedInMember) {
      throw new UnauthorizedException('User not logged in');
    }
    return await this.eventGuestService.sendEventGuestPresenceRequest(loggedInMember?.email, body);
  }

  /**
   * The events list for the All Events page. A signed-in viewer also gets `isGoing` on each item and may filter with
   * `going=true`; that filter needs a user token.
   */
  @Api(server.route.getPLEvents)
  @UseGuards(OptionalUserTokenCheckGuard)
  @NoCache()
  async getPLEvents(@Query() query: Record<string, unknown>, @Req() request: Request) {
    const options = parseEventListQuery(query);
    const viewer = request['userEmail'] ? await this.memberService.findMemberByEmail(request['userEmail']) : null;
    if (options.going && !viewer) {
      throw new UnauthorizedException('Sign in to list the events you are going to');
    }
    return await this.eventService.listPLEvents(options, viewer ? { uid: viewer.uid } : null);
  }

  @Api(server.route.getAllUpcomingEvents)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async getAllUpcomingEvents(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response
  ): Promise<ResponseUpcomingEvents[]> {
    // LAB-3071: optional days / limit / sort=soonest for Home's events rail. The body stays an array, as the contract
    // says; the count before `limit` goes in a header so existing clients see no change.
    const options = parseUpcomingEventsQuery(query);
    const { items, total } = await this.eventService.listUpcomingPLEvents(options);
    if (options.limit) {
      res.setHeader('X-Total-Count', String(total));
    }
    return items;
  }

  // Declared after the static GET /irl/events/upcoming and /irl/events/contributors handlers, so those paths are
  // matched first (LAB-3213).
  @Api(server.route.getPLEventByUid)
  @UseGuards(OptionalUserTokenCheckGuard)
  @NoCache()
  async getPLEventByUid(@Param('uid') uid: string, @Req() request: Request) {
    const viewer = request['userEmail'] ? await this.memberService.findMemberByEmail(request['userEmail']) : null;
    return await this.eventService.getPLEventDetail(uid, viewer);
  }

  // No RBAC on purpose: hiding only narrows who sees it, and a member who lost irlg.going.write can still hide.
  @Api(server.route.updateMyEventVisibility)
  @UseGuards(UserTokenValidation)
  async updateMyEventVisibility(@Param('uid') eventUid: string, @Body() rawBody: unknown, @Req() request) {
    const { showOnProfile } = parseBody<{ showOnProfile: boolean }>(UpdateMyEventVisibilitySchema, rawBody);
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    if (!member) {
      throw new UnauthorizedException('User not logged in');
    }
    return await this.eventGuestService.updateMyEventVisibility(eventUid, member.uid, showOnProfile);
  }

  @Api(server.route.deleteEvent)
  @UseGuards(UserTokenValidation)
  async deleteEvent(@Param('uid') locationUid: string, @Param('eventUid') eventUid: string, @Req() request) {
    const requestor = await this.memberService.findMemberByEmail(request['userEmail']);
    if (!requestor.isDirectoryAdmin) {
      throw new ForbiddenException(`Member isn't authorized to delete the event`);
    }
    return await this.eventService.deleteEventByUid(eventUid);
  }

  @Api(server.route.modifyIRLAggregatedData)
  @UseGuards(UserTokenValidation)
  @UsePipes(ZodValidationPipe)
  async modifyIRLAggregatedData(@Body() body: UpdateIRLAggregatedPriorityDto, @Req() request) {
    const requestor = await this.memberService.findMemberByEmail(request['userEmail']);
    if (!requestor.isDirectoryAdmin) {
      throw new ForbiddenException(
        `Member with email ${request['userEmail']} isn't authorized to modify the event location`
      );
    }
    return await this.eventLocationService.setAggregatedPriority(body);
  }

  @Api(server.route.modifyPLEventLocation)
  @UseGuards(UserTokenValidation)
  @UsePipes(ZodValidationPipe)
  async modifyPLEventLocation(
    @Param('uid') locationUid: string,
    @Body() body: UpdatePLEventLocationSchemaDto,
    @Req() request
  ) {
    const requestor = await this.memberService.findMemberByEmail(request['userEmail']);
    if (!requestor.isDirectoryAdmin) {
      throw new ForbiddenException(
        `Member with email ${request['userEmail']} isn't authorized to modify the event location`
      );
    }
    return await this.eventLocationService.modifyPLEventLocation(locationUid, body);
  }
}
