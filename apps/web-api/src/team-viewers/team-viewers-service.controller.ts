import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  TeamViewersEmailRunRequestSchema,
  type TeamViewersEmailRunResponse,
} from 'libs/contracts/src/schema/team-viewers';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { TeamViewersEmailRunner } from './team-viewers-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class TeamViewersServiceController {
  constructor(private readonly runner: TeamViewersEmailRunner) {}

  /**
   * Runs F1 for 1 to 20 teams now (LAB-3504, QA). Ignores `ACTIVATION_F1_ENABLED` and `ACTIVATION_F1_TEAM_UIDS`;
   * every send rule, the dry run and `IS_EMAIL_ENABLED` still apply. `renderOnly` sends and records nothing and
   * returns each team's rendered email.
   */
  @Post('activation-emails/team-viewers/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<TeamViewersEmailRunResponse> {
    const parsed = TeamViewersEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('teamUids must be 1 to 20 non-empty strings; renderOnly a boolean when given');
    }
    return this.runner.run({ teamUids: parsed.data.teamUids, renderOnly: parsed.data.renderOnly === true });
  }
}
