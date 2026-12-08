import { Controller, ForbiddenException, Get, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import type { TeamViewersResponse } from 'libs/contracts/src/schema/team-viewers';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { MembersService } from '../members/members.service';
import { isTeamViewersPageEnabled } from './team-viewers.constants';
import { TeamViewersService } from './team-viewers.service';

@Controller()
export class TeamViewersController {
  constructor(private readonly teamViewers: TeamViewersService, private readonly membersService: MembersService) {}

  /**
   * `GET v1/teams/:uid/viewers` (LAB-3504): who viewed the team in the window (`TEAM_VIEWERS_WINDOW_DAYS`), for directory admins and the
   * team's current members, leads or not (LAB-3534 R4, `TeamViewersService.isCurrentTeamMember`). 403 for any other
   * signed-in member. 404 while `TEAM_VIEWERS_PAGE_ENABLED` is `false`, and for an unknown or INACTIVE team.
   */
  @Get('v1/teams/:uid/viewers')
  @NoCache()
  @UseGuards(UserTokenValidation)
  async getViewers(
    @Param('uid') uid: string,
    @Req() req: Request & { userEmail?: string }
  ): Promise<TeamViewersResponse> {
    if (!isTeamViewersPageEnabled()) {
      throw new NotFoundException('Not found');
    }
    const team = await this.teamViewers.liveTeam(uid);
    if (!team) {
      throw new NotFoundException(`Team not found with uid ${uid}.`);
    }
    const caller = req.userEmail ? await this.membersService.findMemberByEmail(req.userEmail) : null;
    const allowed =
      !!caller &&
      !caller.deletedAt &&
      (caller.isDirectoryAdmin === true || (await this.teamViewers.isCurrentTeamMember(uid, caller.uid)));
    if (!allowed) {
      throw new ForbiddenException('Only the team members and directory admins can see who viewed this team');
    }
    return this.teamViewers.toResponse(await this.teamViewers.summary(team));
  }
}
