import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  HostLinksBackfillRequestSchema,
  type HostLinksBackfillResponse,
} from 'libs/contracts/src/schema/pl-event-host-links-backfill';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { PLEventHostLinksBackfillService } from './pl-event-host-links-backfill.service';

@ApiTags('IRL events - Service')
@Controller('v1/service')
@UseGuards(ServiceAuthGuard)
export class PLEventHostLinksBackfillController {
  constructor(private readonly backfill: PLEventHostLinksBackfillService) {}

  /**
   * LAB-3681 (one-off): gives approved events that have not ended the host links and "going" rows that a save gives
   * (LAB-3638, LAB-3655). A dry run unless `dryRun` is `false`. Sends no email.
   */
  @Post('irl/events/host-links/backfill')
  @HttpCode(200)
  async run(@Body() body?: unknown): Promise<HostLinksBackfillResponse> {
    const parsed = HostLinksBackfillRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(
        'dryRun must be a boolean; eventUids 1 to 200 non-empty strings when sent; no other keys'
      );
    }
    return this.backfill.run({ dryRun: parsed.data.dryRun !== false, eventUids: parsed.data.eventUids });
  }
}
