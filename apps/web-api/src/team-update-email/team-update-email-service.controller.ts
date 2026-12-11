import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  TeamUpdateEmailRunRequestSchema,
  type TeamUpdateEmailRunResponse,
} from 'libs/contracts/src/schema/team-update-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { TeamUpdateEmailRunner } from './team-update-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class TeamUpdateEmailServiceController {
  constructor(private readonly runner: TeamUpdateEmailRunner) {}

  /**
   * Runs the "update your team" email for 1 to 20 teams now (LAB-3606, QA). Ignores `ACTIVATION_TEAM_UPDATE_ENABLED` and
   * `ACTIVATION_TEAM_UPDATE_TEAM_UIDS`; every send rule, the dry run and `IS_EMAIL_ENABLED` still apply. `renderOnly`
   * sends and records nothing and returns each lead's rendered email.
   */
  @Post('activation-emails/team-update/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<TeamUpdateEmailRunResponse> {
    const parsed = TeamUpdateEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(
        'teamUids must be 1 to 20 non-empty strings; renderOnly a boolean when given; no other keys'
      );
    }
    return this.runner.run({ teamUids: parsed.data.teamUids, renderOnly: parsed.data.renderOnly === true });
  }
}
