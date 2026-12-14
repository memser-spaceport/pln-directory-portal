import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ViewedTeamEmailRunRequestSchema,
  type ViewedTeamEmailRunResponse,
} from 'libs/contracts/src/schema/viewed-team-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { ViewedTeamEmailRunner } from './viewed-team-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class ViewedTeamEmailServiceController {
  constructor(private readonly runner: ViewedTeamEmailRunner) {}

  /**
   * Runs T2 now (LAB-3625, QA): for 1 to 20 given viewers (`memberUids` is required, LAB-3624; only the cron runs everyone). Ignores
   * `ACTIVATION_T2_ENABLED`; every T2 check and send rule, the dry run and `IS_EMAIL_ENABLED` still apply. `renderOnly`
   * sends and records nothing and returns each rendered email.
   */
  @Post('activation-emails/viewed-team/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<ViewedTeamEmailRunResponse> {
    const parsed = ViewedTeamEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(
        'memberUids is required: 1 to 20 non-empty strings; renderOnly a boolean; no other keys'
      );
    }
    return this.runner.run({ memberUids: parsed.data.memberUids, renderOnly: parsed.data.renderOnly === true });
  }
}
