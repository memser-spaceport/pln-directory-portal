import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { NoCache } from '../decorators/no-cache.decorator';
import { VISITOR_ID_HEADER, isValidVisitorId } from '../anon-views/anon-views.util';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { TeamPageViewsService } from './team-page-views.service';

@Controller()
export class TeamPageViewsController {
  constructor(private readonly teamPageViews: TeamPageViewsService) {}

  /**
   * `POST /v1/teams/:uid/views` (LAB-3507): the frontend calls it once per load of a team profile page, signed
   * in, or (LAB-3554) signed out with the visitor id header `X-Visitor-Id`, the `plVisitorId` cookie. No
   * body; 204 on success; no session and no valid visitor id is 401.
   */
  @Post('v1/teams/:uid/views')
  @HttpCode(HttpStatus.NO_CONTENT)
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async recordView(
    @Param('uid') uid: string,
    @Req() req: Request & { userEmail?: string },
    @Headers(VISITOR_ID_HEADER) visitorId?: string,
    @Headers('user-agent') userAgent?: string
  ): Promise<void> {
    if (req.userEmail) {
      await this.teamPageViews.recordView(req.userEmail, uid);
    } else if (isValidVisitorId(visitorId)) {
      await this.teamPageViews.recordAnonView(visitorId, userAgent, uid);
    } else {
      throw new UnauthorizedException('Invalid Session. Please login and try again');
    }
  }
}
