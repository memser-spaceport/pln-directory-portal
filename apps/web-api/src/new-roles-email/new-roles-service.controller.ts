import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  NewRolesEmailRunRequestSchema,
  type NewRolesEmailRunResponse,
} from 'libs/contracts/src/schema/new-roles-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { NewRolesEmailRunner } from './new-roles-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class NewRolesServiceController {
  constructor(private readonly runner: NewRolesEmailRunner) {}

  /**
   * Runs J3 now (LAB-3505, QA): for 1 to 20 given members, or without `memberUids` for the cron's selection. Ignores
   * `ACTIVATION_J3_ENABLED`; every J3 check and send rule, the dry run and `IS_EMAIL_ENABLED` still apply.
   * `renderOnly` sends and records nothing and returns each member's rendered email.
   */
  @Post('activation-emails/new-roles/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<NewRolesEmailRunResponse> {
    const parsed = NewRolesEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('memberUids must be 1 to 20 non-empty strings when given; renderOnly a boolean');
    }
    return this.runner.run({ memberUids: parsed.data.memberUids, renderOnly: parsed.data.renderOnly === true });
  }
}
