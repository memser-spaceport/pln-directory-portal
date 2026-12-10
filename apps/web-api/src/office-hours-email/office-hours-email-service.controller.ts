import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  OfficeHoursEmailRunRequestSchema,
  type OfficeHoursEmailRunResponse,
} from 'libs/contracts/src/schema/office-hours-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class OfficeHoursEmailServiceController {
  constructor(private readonly runner: OfficeHoursEmailRunner) {}

  /**
   * Runs F4 now (LAB-3596, QA): for 1 to 20 given members, or without `memberUids` for the cron's selection. Ignores
   * `ACTIVATION_F4_ENABLED`; every F4 check and send rule, the dry run and `IS_EMAIL_ENABLED` still apply.
   * `renderOnly` sends and records nothing and returns each member's rendered email.
   */
  @Post('activation-emails/office-hours/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<OfficeHoursEmailRunResponse> {
    const parsed = OfficeHoursEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('memberUids must be 1 to 20 non-empty strings when given; renderOnly a boolean');
    }
    return this.runner.run({ memberUids: parsed.data.memberUids, renderOnly: parsed.data.renderOnly === true });
  }
}
