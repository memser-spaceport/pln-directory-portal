import { Controller, Get, Header, Injectable } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { NoCache } from '../decorators/no-cache.decorator';
import { PrismaHealthIndicator } from './prisma.health';

@Injectable()
@Controller('health')
export class HealthController {
  constructor(
    private health: HealthCheckService,
    private prismaHealthIndicator: PrismaHealthIndicator,
  ) {}

  @Get()
  @HealthCheck()
  @NoCache()
  healthCheck() {
    return this.health.check([
      () => this.prismaHealthIndicator.isHealthy('prisma'),
    ]);
  }

  /**
   * For the liveness probe (LAB-3824): says only that the process answers HTTP. Do not add a check of the database or
   * of any other service here. A failed liveness probe restarts the pod, and a restart does not repair those.
   */
  @Get('live')
  @SkipThrottle()
  @NoCache()
  @Header('Cache-Control', 'no-store')
  live() {
    return { status: 'ok' };
  }
}
