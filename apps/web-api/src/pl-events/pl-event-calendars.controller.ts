import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  Param,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { apiEventCalendars } from 'libs/contracts/src/lib/contract-pl-event-calendars';
import { eventIssuesMessage } from 'libs/contracts/src/schema/pl-event-body';
import {
  PLEventCalendarCreateBody,
  PLEventCalendarCreateBodySchema,
  PLEventCalendarFollowBody,
  PLEventCalendarFollowBodySchema,
  PLEventCalendarPatchBody,
  PLEventCalendarPatchBodySchema,
} from 'libs/contracts/src/schema/pl-event-calendar';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { MembersService } from '../members/members.service';
import { calendarNotificationSwitches } from './pl-event-calendar-notifications.constants';
import { PLEventCalendarsService } from './pl-event-calendars.service';

const server = initNestServer(apiEventCalendars);

/**
 * `@Api` does not validate bodies or queries in this app, so each route parses its own (400 before any read or
 * write). The problems go out as one line of text: the API's error filter returns `message` only when it is text.
 */
function parse<T>(schema: { safeParse: (input: unknown) => any }, input: unknown): T {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    throw new BadRequestException(eventIssuesMessage(parsed.error.issues));
  }
  return parsed.data as T;
}

/**
 * Event calendars and calendar follows (LAB-3664). No route is cached: most answer per viewer. `mine` is
 * declared before `:uid`, so the static path is matched first.
 *
 * `GET /v1/irl/events/facets` (LAB-3712) is here and not with the event form lookups: those answer 404 while
 * `EVENTS_LOCAL_SUBMIT_ENABLED` is off, and calendars do not depend on that flag.
 */
@Controller()
export class PLEventCalendarsController {
  constructor(private readonly memberService: MembersService, private readonly calendars: PLEventCalendarsService) {}

  /** The same answer for every signed-in caller, so the token is enough: no member is read. */
  @Api(server.route.getPLEventFacets)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getFacets() {
    return await this.calendars.facets();
  }

  /** Public, and `no-store`: a page that reads an old answer would promise a notification that is not sent. */
  @Api(server.route.getPLEventCalendarNotifications)
  @NoCache()
  @Header('Cache-Control', 'no-store')
  getNotificationSwitches() {
    return calendarNotificationSwitches();
  }

  @Api(server.route.getMyPLEventCalendars)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getMine(@Req() request: Request) {
    const member = await this.requireMember(request);
    return await this.calendars.listMine(member.uid);
  }

  @Api(server.route.createPLEventCalendar)
  @UseGuards(UserTokenValidation)
  @HttpCode(201)
  @NoCache()
  async create(@Body() rawBody: unknown, @Req() request: Request) {
    const body = parse<PLEventCalendarCreateBody>(PLEventCalendarCreateBodySchema, rawBody);
    const member = await this.requireMember(request);
    return await this.calendars.create(member.uid, body);
  }

  @Api(server.route.getPLEventCalendar)
  @UseGuards(OptionalUserTokenCheckGuard)
  @NoCache()
  async read(@Param('uid') uid: string, @Req() request: Request) {
    const email: string | undefined = request['userEmail'];
    const member = email ? await this.memberService.findMemberByEmail(email) : null;
    return await this.calendars.read(uid, member ? { uid: member.uid } : null);
  }

  @Api(server.route.updatePLEventCalendar)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async update(@Param('uid') uid: string, @Body() rawBody: unknown, @Req() request: Request) {
    const body = parse<PLEventCalendarPatchBody>(PLEventCalendarPatchBodySchema, rawBody);
    const member = await this.requireMember(request);
    return await this.calendars.update(uid, member.uid, body);
  }

  @Api(server.route.deletePLEventCalendar)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async remove(@Param('uid') uid: string, @Req() request: Request) {
    const member = await this.requireMember(request);
    return await this.calendars.remove(uid, member.uid);
  }

  @Api(server.route.followPLEventCalendarTarget)
  @UseGuards(UserTokenValidation)
  @HttpCode(201)
  @NoCache()
  async follow(@Body() rawBody: unknown, @Req() request: Request) {
    const target = parse<PLEventCalendarFollowBody>(PLEventCalendarFollowBodySchema, rawBody);
    const member = await this.requireMember(request);
    return await this.calendars.follow(member.uid, target);
  }

  @Api(server.route.unfollowPLEventCalendarTarget)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async unfollow(@Query() query: Record<string, unknown>, @Req() request: Request) {
    const target = parse<PLEventCalendarFollowBody>(PLEventCalendarFollowBodySchema, query);
    const member = await this.requireMember(request);
    return await this.calendars.unfollow(member.uid, target);
  }

  private async requireMember(request: Request) {
    const email: string | undefined = request['userEmail'];
    const member = email ? await this.memberService.findMemberByEmail(email) : null;
    if (!member) {
      throw new UnauthorizedException('Sign in to work with calendars');
    }
    return member;
  }
}
