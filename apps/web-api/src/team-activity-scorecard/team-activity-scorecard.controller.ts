import { Body, Controller, Get, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { NoCache } from '../decorators/no-cache.decorator';
import { TeamActivityScorecardService } from './team-activity-scorecard.service';
import { ListScorecardsQuery, ListScorecardsQueryDto, RunScorecardBodyDto } from './dto/team-activity-scorecard.dto';

/** Admin view of team activity scorecards (LAB-3567). Own prefix: `v1/admin/teams/:uid` would capture static segments. */
@ApiTags('Admin - Team activity scorecard')
@Controller('v1/admin/team-activity-scorecards')
@UseGuards(AdminAuthGuard)
@NoCache()
export class TeamActivityScorecardController {
  constructor(private readonly scorecard: TeamActivityScorecardService) {}

  @Get()
  async list(@Query(new ZodValidationPipe()) query: ListScorecardsQueryDto) {
    return this.scorecard.list(query as ListScorecardsQuery);
  }

  /**
   * Runs the scorecard now, regardless of the job flag. With a team uid it runs that team and returns the
   * result; without one it starts a full run in the background (202, 409 when one is already running).
   */
  @Post('run')
  async run(@Body(new ZodValidationPipe()) body: RunScorecardBodyDto, @Res({ passthrough: true }) res: Response) {
    if (body?.teamUid) {
      res.status(200);
      return this.scorecard.run({ teamUid: body.teamUid });
    }
    res.status(202);
    return this.scorecard.startFullRun();
  }
}
