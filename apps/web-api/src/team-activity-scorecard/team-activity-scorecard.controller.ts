import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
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

  /** Runs the scorecard now (optionally for one team), regardless of the job flag. */
  @Post('run')
  @HttpCode(200)
  async run(@Body(new ZodValidationPipe()) body: RunScorecardBodyDto) {
    return this.scorecard.run({ teamUid: body?.teamUid });
  }
}
