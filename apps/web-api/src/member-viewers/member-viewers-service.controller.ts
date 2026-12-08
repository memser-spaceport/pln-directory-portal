import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  MemberViewersEmailRunRequestSchema,
  type MemberViewersEmailRunResponse,
} from 'libs/contracts/src/schema/member-viewers';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { MemberViewersEmailRunner } from './member-viewers-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class MemberViewersServiceController {
  constructor(private readonly runner: MemberViewersEmailRunner) {}

  /**
   * Runs M1 for 1 to 20 members now (LAB-3547, QA). Ignores `ACTIVATION_M1_ENABLED` and `ACTIVATION_M1_MEMBER_UIDS`;
   * every M1 check and send rule, the dry run and `IS_EMAIL_ENABLED` still apply. `renderOnly` sends and records
   * nothing and returns each member's rendered email.
   */
  @Post('activation-emails/member-viewers/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<MemberViewersEmailRunResponse> {
    const parsed = MemberViewersEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('memberUids must be 1 to 20 non-empty strings; renderOnly a boolean when given');
    }
    return this.runner.run({ memberUids: parsed.data.memberUids, renderOnly: parsed.data.renderOnly === true });
  }
}
