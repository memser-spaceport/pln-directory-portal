import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { TeamFundingJob } from './team-funding.job';

@ApiTags('Team Funding - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class TeamFundingServiceController {
  constructor(private readonly job: TeamFundingJob) {}

  @Post('team-funding/run')
  async run(@Body() body: { teamUid?: string } = {}) {
    return this.job.runLocked({ teamUid: body?.teamUid });
  }
}
