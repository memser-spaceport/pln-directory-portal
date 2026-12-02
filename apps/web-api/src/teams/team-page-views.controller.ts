import { Controller, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { TeamPageViewsService } from './team-page-views.service';

@Controller()
export class TeamPageViewsController {
  constructor(private readonly teamPageViews: TeamPageViewsService) {}

  /**
   * `POST /v1/teams/:uid/views` (LAB-3507): the frontend calls it once per load of a team profile page, signed in
   * only. No body; 204 on success.
   */
  @Post('v1/teams/:uid/views')
  @HttpCode(HttpStatus.NO_CONTENT)
  @NoCache()
  @UseGuards(UserTokenValidation)
  async recordView(@Param('uid') uid: string, @Req() req: Request & { userEmail?: string }): Promise<void> {
    await this.teamPageViews.recordView(req.userEmail, uid);
  }
}
