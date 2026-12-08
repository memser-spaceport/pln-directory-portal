import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../shared/prisma.service';
import { ANON_VIEW_RETENTION_DAYS } from './anon-views.util';

/** LAB-3554: deletes anonymous view rows older than `ANON_VIEW_RETENTION_DAYS`, daily at 03:30 UTC. */
@Injectable()
export class AnonViewsCleanupService {
  private readonly logger = new Logger(AnonViewsCleanupService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(process.env.ANON_VIEWS_CLEANUP_CRON || '30 3 * * *', { name: 'anon-views-cleanup', timeZone: 'UTC' })
  async scheduled(): Promise<void> {
    try {
      await this.deleteExpired();
    } catch (error) {
      this.logger.error(`Anonymous views cleanup failed: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Returns the number of rows deleted from the member and the team table. */
  async deleteExpired(): Promise<{ members: number; teams: number }> {
    const days = ANON_VIEW_RETENTION_DAYS;
    const members = await this.prisma.$executeRaw`
      DELETE FROM "MemberProfileAnonViewDay" WHERE "day" < (now() AT TIME ZONE 'UTC')::date - ${days}::int
    `;
    const teams = await this.prisma.$executeRaw`
      DELETE FROM "TeamPageAnonViewDay" WHERE "day" < (now() AT TIME ZONE 'UTC')::date - ${days}::int
    `;
    this.logger.log(`Deleted anonymous views older than ${days} days: ${members} member rows, ${teams} team rows`);
    return { members, teams };
  }
}
