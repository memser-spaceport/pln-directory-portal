import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  forwardRef,
  Inject,
  Param,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { apiEvents } from 'libs/contracts/src/lib/contract-pl-events';
import { TeamEventAttendanceBodySchema } from 'libs/contracts/src/schema/team-event-attendance';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { MembersService } from '../members/members.service';
import { TeamEventAttendanceService } from './team-event-attendance.service';
import type { TeamEventAttendanceRequester } from './team-event-attendance.types';

const server = initNestServer(apiEvents);

/** Who from a team is going to an event, set by a team lead or a directory admin (LAB-3488). */
@Controller()
export class TeamEventAttendanceController {
  constructor(
    private readonly attendanceService: TeamEventAttendanceService,
    @Inject(forwardRef(() => MembersService))
    private readonly membersService: MembersService
  ) {}

  @Api(server.route.getTeamEventAttendance)
  @UseGuards(UserTokenValidation)
  @NoCache()
  async getTeamEventAttendance(
    @Param('uid') teamUid: string,
    @Param('eventUid') eventUid: string,
    @Req() request: Request
  ) {
    const requester = await this.requesterOf(request);
    return await this.attendanceService.getAttendance({ teamUid, eventUid, requester });
  }

  @Api(server.route.updateTeamEventAttendance)
  @UseGuards(UserTokenValidation)
  async updateTeamEventAttendance(
    @Param('uid') teamUid: string,
    @Param('eventUid') eventUid: string,
    @Body() rawBody: unknown,
    @Req() request: Request
  ) {
    // `@Api` does not validate bodies in this app: 400 before any read.
    const parsed = TeamEventAttendanceBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    const requester = await this.requesterOf(request);
    return await this.attendanceService.saveAttendance({
      teamUid,
      eventUid,
      requester,
      memberUids: parsed.data.memberUids,
    });
  }

  private async requesterOf(request: Request): Promise<TeamEventAttendanceRequester> {
    const email: string = request['userEmail'];
    const member = await this.membersService.findMemberByEmail(email);
    if (!member) {
      throw new ForbiddenException('Only a lead of this team or a directory admin can manage its event attendance.');
    }
    return { uid: member.uid, name: member.name, email, isAdmin: this.membersService.checkIfAdminUser(member) };
  }
}
