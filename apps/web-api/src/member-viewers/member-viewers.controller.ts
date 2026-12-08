import { Controller, ForbiddenException, Get, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import type { MemberViewersResponse } from 'libs/contracts/src/schema/member-viewers';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { isMemberViewersPageEnabled } from './member-viewers.constants';
import { MemberViewersService } from './member-viewers.service';

@Controller()
export class MemberViewersController {
  constructor(private readonly memberViewers: MemberViewersService) {}

  /**
   * `GET v1/members/:uid/viewers` (LAB-3547): who viewed the member's profile in the window
   * (`MEMBER_VIEWERS_WINDOW_DAYS`), for that member only. Unlike F1, directory admins get 403 too (R6). 404 while
   * `MEMBER_VIEWERS_PAGE_ENABLED` is `false`, and for an unknown or deleted member.
   */
  @Get('v1/members/:uid/viewers')
  @NoCache()
  @UseGuards(UserTokenValidation)
  async getViewers(
    @Param('uid') uid: string,
    @Req() req: Request & { userEmail?: string }
  ): Promise<MemberViewersResponse> {
    if (!isMemberViewersPageEnabled()) {
      throw new NotFoundException('Not found');
    }
    const member = await this.memberViewers.liveMember(uid);
    if (!member) {
      throw new NotFoundException(`Member not found with uid ${uid}.`);
    }
    const callerUid = await this.memberViewers.callerUid(req.userEmail);
    if (callerUid !== member.uid) {
      throw new ForbiddenException('Only this member can see who viewed their profile');
    }
    return this.memberViewers.toResponse(await this.memberViewers.summary(member));
  }
}
