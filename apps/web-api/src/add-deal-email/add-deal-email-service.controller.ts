import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AddDealEmailRunRequestSchema, type AddDealEmailRunResponse } from 'libs/contracts/src/schema/add-deal-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { AddDealEmailRunner } from './add-deal-email.runner';

@ApiTags('Activation emails - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class AddDealEmailServiceController {
  constructor(private readonly runner: AddDealEmailRunner) {}

  /**
   * Runs F2 once (LAB-3598), started by hand when the Deals page opens to all network teams: for 1 to 20 given teams,
   * or with `allTeams: true` for every team with a product. Neither is a 400: a body the server does not parse arrives
   * empty and must not mail everyone. Unless `ACTIVATION_F2_ENABLED` is `true` it only lists who would get F2. Every send rule, the dry run and `IS_EMAIL_ENABLED` still apply. `renderOnly` sends and records
   * nothing and returns the rendered emails.
   */
  @Post('activation-emails/add-deal/run')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<AddDealEmailRunResponse> {
    const parsed = AddDealEmailRunRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Give either teamUids (1 to 20 non-empty strings) or allTeams: true, as a JSON body; renderOnly is a boolean'
      );
    }
    const { teamUids } = parsed.data;
    const renderOnly = parsed.data.renderOnly === true;
    return this.runner.run(teamUids ? { teamUids, renderOnly } : { allTeams: true, renderOnly });
  }
}
