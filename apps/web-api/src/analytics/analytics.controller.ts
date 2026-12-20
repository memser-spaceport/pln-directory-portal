import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req, UseGuards, UsePipes } from '@nestjs/common';

import { Request } from 'express';
import { AnalyticsService } from './service/analytics.service';
import {AnalyticsReadService} from "./service/analytics.read.service";
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { createZodDto, ZodValidationPipe } from '@abitia/zod-dto';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { AdminAuthGuard } from '../guards/admin-auth.guard';

const MAX_BATCH_EVENTS = 100;

const TrackEventSchema = z.object({
  name: z.string().min(1).max(200),
  distinctId: z.string().min(1).max(200),
  properties: z.record(z.any()).optional(),
});
const BatchTrackSchema = z.object({ events: z.array(TrackEventSchema).max(MAX_BATCH_EVENTS) });

class TrackEventDto extends createZodDto(TrackEventSchema) {}
class BatchTrackDto extends createZodDto(BatchTrackSchema) {}

/** Anonymous callers cannot claim an identity: drop client-supplied userId/userEmail. */
function clientProperties(props: Record<string, any> | undefined, req: Request) {
  const { userId, userEmail: _ignoredUserEmail, ...rest } = props || {};
  return (req as any).userEmail ? { ...rest, userId, userEmail: (req as any).userEmail } : { ...rest, userId: null };
}

class GetEventsQueryDto {
  eventType?: string;
  userId?: string;
  sessionId?: string;
  anonymousId?: string;
  since?: string; // ISO date
  until?: string; // ISO date
  limit?: string; // number as string
}

/**
 * REST controller for analytics ingestion & quick querying
 * - POST /analytics/track  : single event
 * - POST /analytics/batch  : multiple events
 * - GET  /analytics/events : quick filter (uses your DB provider when HYBRID/DB is active)
 */
@Controller('analytics')
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly analyticsReadService: AnalyticsReadService,
  ) {}

  @Post('track')
  @Throttle(120, 60)
  @UseGuards(OptionalUserTokenCheckGuard)
  @UsePipes(ZodValidationPipe)
  @HttpCode(HttpStatus.OK)
  async track(@Body() dto: TrackEventDto, @Req() req: Request) {
    const ip =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      '';
    const ua = req.headers['user-agent'] || '';

    const properties = {
      ...clientProperties(dto.properties, req),
      requestIp: ip,
      userAgent: ua,
    };

    await this.analyticsService.trackEvent({
      name: dto.name,
      distinctId: dto.distinctId,
      properties,
    });

    return { ok: true };
  }

  @Post('batch')
  @Throttle(30, 60)
  @UseGuards(OptionalUserTokenCheckGuard)
  @UsePipes(ZodValidationPipe)
  @HttpCode(HttpStatus.OK)
  async batch(@Body() dto: BatchTrackDto, @Req() req: Request) {
    const ip =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      '';
    const ua = req.headers['user-agent'] || '';

    await Promise.all(
      dto.events.map((e) =>
        this.analyticsService.trackEvent({
          name: e.name,
          distinctId: e.distinctId,
          properties: {
            ...clientProperties(e.properties, req),
            requestIp: ip,
            userAgent: ua,
          },
        }),
      ),
    );

    return { ok: true, count: dto.events.length };
  }

  /**
   * Lightweight query endpoint (for internal dashboards / debugging).
   * Note: Works when DB storage is enabled (ANALYTICS_PROVIDER=DB or HYBRID).
   * If only PostHog/Console is enabled, this returns 200 with an empty set.
   */
  @Get('events/all')
  @UseGuards(AdminAuthGuard)
  async getEvents(@Query() q: GetEventsQueryDto) {
    const rows = await this.analyticsReadService.getEvents(q);
    return {
      ok: true,
      filters: q,
      rows,
    };
  }
}
