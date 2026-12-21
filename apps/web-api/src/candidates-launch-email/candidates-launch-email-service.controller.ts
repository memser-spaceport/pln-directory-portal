import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CandidatesLaunchEmailRunRequestSchema,
  type CandidatesLaunchEmailRunResponse,
} from 'libs/contracts/src/schema/candidates-launch-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { CandidatesLaunchEmailRunner } from './candidates-launch-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class CandidatesLaunchEmailServiceController {
  constructor(private readonly runner: CandidatesLaunchEmailRunner) {}

  /**
   * LAB-3728 (one-time): sends the Candidates launch email to the leads and founders of the selected teams. A dry run
   * unless `dryRun` is `false`; `ACTIVATION_EMAIL_DRY_RUN` and `IS_EMAIL_ENABLED` still apply. `memberUids` limits it to a
   * test list. Nobody gets it twice.
   */
  @Post('candidates-launch-email/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<CandidatesLaunchEmailRunResponse> {
    const parsed = CandidatesLaunchEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(
        'dryRun must be a boolean; memberUids 1 to 200 non-empty strings when sent; no other keys'
      );
    }
    return this.runner.run({ dryRun: parsed.data.dryRun !== false, memberUids: parsed.data.memberUids });
  }
}
