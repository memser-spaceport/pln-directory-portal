import { BadRequestException, Controller, Param, Query, Req, UseGuards } from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { apiTeamFunding } from 'libs/contracts/src/lib/contract-team-funding';
import { TeamInvestmentsQuery, TeamInvestmentsQueryParams } from 'libs/contracts/src/schema/team-funding';
import { NoCache } from '../decorators/no-cache.decorator';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { TeamFundingQueryService } from './team-funding-query.service';

const server = initNestServer(apiTeamFunding);

export function parseTeamInvestmentsQuery(raw: unknown): TeamInvestmentsQuery {
  const parsed = TeamInvestmentsQueryParams.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues);
  }
  return {
    page: parsed.data.page ?? 1,
    limit: parsed.data.limit ?? 20,
  };
}

@Controller()
export class TeamFundingController {
  constructor(private readonly teamFundingQueryService: TeamFundingQueryService) {}

  @Api(server.route.getTeamFunding)
  @UseGuards(OptionalUserTokenCheckGuard)
  @NoCache()
  async getTeamFunding(@Param('uid') uid: string, @Req() request: Request) {
    const userEmail: string | undefined = request['userEmail'];
    return this.teamFundingQueryService.getTeamFunding(uid, userEmail);
  }

  @Api(server.route.getTeamInvestments)
  @UseGuards(OptionalUserTokenCheckGuard)
  @NoCache()
  async getTeamInvestments(@Param('uid') uid: string, @Query() rawQuery: unknown, @Req() request: Request) {
    const query = parseTeamInvestmentsQuery(rawQuery);
    const userEmail: string | undefined = request['userEmail'];
    return this.teamFundingQueryService.getTeamInvestments(uid, query, userEmail);
  }
}
