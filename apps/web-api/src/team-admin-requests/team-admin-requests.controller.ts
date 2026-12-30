import { BadRequestException, Body, Controller, HttpCode, Param, Req, UseGuards } from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { apiTeamAdminRequests } from 'libs/contracts/src/lib/contract-team-admin-requests';
import {
  CreateTeamAdminRequestBodySchema,
  TeamAdminRequestDecisionBodySchema,
} from 'libs/contracts/src/schema/team-admin-request';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { TeamAdminRequestsService } from './team-admin-requests.service';

const server = initNestServer(apiTeamAdminRequests);

/** A member asks for Team Admin, a reviewer of the team decides (LAB-3815). */
@Controller()
@UseGuards(UserTokenValidation)
export class TeamAdminRequestsController {
  constructor(private readonly requests: TeamAdminRequestsService) {}

  // Before `:requestUid`, which would match `mine`.
  @Api(server.route.getMyTeamAdminRequest)
  @NoCache()
  async mine(@Param('uid') teamUid: string, @Req() request: Request) {
    return await this.requests.mine(teamUid, request['userEmail']);
  }

  @Api(server.route.createTeamAdminRequest)
  @NoCache()
  async ask(@Param('uid') teamUid: string, @Body() rawBody: unknown, @Req() request: Request) {
    parse(CreateTeamAdminRequestBodySchema.safeParse(rawBody ?? {}));
    return await this.requests.ask(teamUid, request['userEmail']);
  }

  @Api(server.route.getTeamAdminRequests)
  @NoCache()
  async list(@Param('uid') teamUid: string, @Req() request: Request) {
    return await this.requests.list(teamUid, request['userEmail']);
  }

  @Api(server.route.getTeamAdminRequest)
  @NoCache()
  async one(@Param('uid') teamUid: string, @Param('requestUid') requestUid: string, @Req() request: Request) {
    return await this.requests.one(teamUid, requestUid, request['userEmail']);
  }

  @Api(server.route.decideTeamAdminRequest)
  @HttpCode(200)
  @NoCache()
  async decide(
    @Param('uid') teamUid: string,
    @Param('requestUid') requestUid: string,
    @Body() rawBody: unknown,
    @Req() request: Request
  ) {
    const { decision } = parse(TeamAdminRequestDecisionBodySchema.safeParse(rawBody));
    return await this.requests.decide({ teamUid, requestUid, email: request['userEmail'], decision });
  }
}

/** `@Api` does not validate bodies in this app. */
function parse<T>(
  result: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }
): T {
  if (result.success === false) throw new BadRequestException(result.error.issues[0].message);
  return result.data;
}
