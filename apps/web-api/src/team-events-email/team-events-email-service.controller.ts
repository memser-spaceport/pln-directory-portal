import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  TeamEventsEmailRunRequestSchema,
  type TeamEventsEmailRunResponse,
} from 'libs/contracts/src/schema/team-events-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { TeamEventsEmailRunner } from './team-events-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class TeamEventsEmailServiceController {
  constructor(private readonly runner: TeamEventsEmailRunner) {}

  /**
   * Runs F3 for 1 to 20 teams now (LAB-3599, QA). Ignores `ACTIVATION_F3_ENABLED` and `ACTIVATION_F3_TEAM_UIDS`; every
   * send rule, the dry run and `IS_EMAIL_ENABLED` still apply. `renderOnly` sends and records nothing and returns the
   * rendered email of each team that has a matching event.
   */
  @Post('activation-emails/team-events/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<TeamEventsEmailRunResponse> {
    const parsed = TeamEventsEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('teamUids must be 1 to 20 non-empty strings; renderOnly a boolean when given');
    }
    return this.runner.run({ teamUids: parsed.data.teamUids, renderOnly: parsed.data.renderOnly === true });
  }
}
