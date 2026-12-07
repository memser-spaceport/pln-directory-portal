import { Controller, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { MemberProfileViewsService } from './member-profile-views.service';

@Controller()
export class MemberProfileViewsController {
  constructor(private readonly memberProfileViews: MemberProfileViewsService) {}

  /**
   * `POST /v1/members/:uid/views` (LAB-3546): the frontend calls it once per load of a member profile page, signed
   * in only. No body; 204 on success.
   */
  @Post('v1/members/:uid/views')
  @HttpCode(HttpStatus.NO_CONTENT)
  @NoCache()
  @UseGuards(UserTokenValidation)
  async recordView(@Param('uid') uid: string, @Req() req: Request & { userEmail?: string }): Promise<void> {
    await this.memberProfileViews.recordView(req.userEmail, uid);
  }
}
