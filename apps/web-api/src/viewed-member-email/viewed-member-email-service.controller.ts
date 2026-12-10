import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ViewedMemberEmailRunRequestSchema,
  type ViewedMemberEmailRunResponse,
} from 'libs/contracts/src/schema/viewed-member-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { ViewedMemberEmailRunner } from './viewed-member-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class ViewedMemberEmailServiceController {
  constructor(private readonly runner: ViewedMemberEmailRunner) {}

  /**
   * Runs T2 now (LAB-3600, QA): for 1 to 20 given viewers, or without `memberUids` for the cron's selection. Ignores
   * `ACTIVATION_T2_ENABLED`; every T2 check and send rule, the dry run and `IS_EMAIL_ENABLED` still apply.
   * `renderOnly` sends and records nothing and returns each rendered email.
   */
  @Post('activation-emails/viewed-member/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<ViewedMemberEmailRunResponse> {
    const parsed = ViewedMemberEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('memberUids must be 1 to 20 non-empty strings when given; renderOnly a boolean');
    }
    return this.runner.run({ memberUids: parsed.data.memberUids, renderOnly: parsed.data.renderOnly === true });
  }
}
