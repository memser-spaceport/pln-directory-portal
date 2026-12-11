import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { NoCache } from '../decorators/no-cache.decorator';
import { TeamClosureReviewService } from './team-closure-review.service';
import {
  DismissClosureCandidateBodyDto,
  ListClosureCandidatesQuery,
  ListClosureCandidatesQueryDto,
  ReactivateClosureCandidateBodyDto,
} from './dto/team-closure-review.dto';

/** Admin review queue for teams that may have closed (LAB-3393, LAB-3567). Static routes come before `:uid` routes. */
@ApiTags('Admin - Team closure review')
@Controller('v1/admin/team-closure-candidates')
@UseGuards(AdminAuthGuard)
@NoCache()
export class TeamClosureReviewController {
  constructor(private readonly review: TeamClosureReviewService) {}

  @Get()
  async list(@Query(new ZodValidationPipe()) query: ListClosureCandidatesQueryDto) {
    return this.review.list(query as ListClosureCandidatesQuery);
  }

  /** Outcome counts by source and decision path; no team or member details. */
  @Get('stats')
  async stats() {
    return this.review.stats();
  }

  /** Runs a review pass now, regardless of the job flag. */
  @Post('run')
  @HttpCode(200)
  async run() {
    return this.review.runReview();
  }

  @Post(':uid/confirm')
  @HttpCode(200)
  async confirm(@Param('uid') uid: string, @Req() req: any) {
    return this.review.confirm(uid, req?.user?.memberUid);
  }

  @Post(':uid/dismiss')
  @HttpCode(200)
  async dismiss(
    @Param('uid') uid: string,
    @Body(new ZodValidationPipe()) body: DismissClosureCandidateBodyDto,
    @Req() req: any
  ) {
    return this.review.dismiss(uid, req?.user?.memberUid, body?.note);
  }

  /** Undoes a confirmed closure (manual or automatic): the team is ACTIVE again. */
  @Post(':uid/reactivate')
  @HttpCode(200)
  async reactivate(
    @Param('uid') uid: string,
    @Body(new ZodValidationPipe()) body: ReactivateClosureCandidateBodyDto,
    @Req() req: any
  ) {
    return this.review.reactivate(uid, req?.user?.memberUid, body?.note);
  }
}
