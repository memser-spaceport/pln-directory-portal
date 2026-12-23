import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { calendarNotificationSwitches } from './pl-event-calendar-notifications.constants';
import { PLEventCalendarScanService } from './pl-event-calendar-scan.service';

/**
 * Looks for changed events every minute while in-app calendar notices are on (LAB-3751). Every pod fires it; the scan's
 * advisory lock lets one work. Off, it touches no table, so switching on later starts from a silent refill.
 */
@Injectable()
export class PLEventCalendarScanJob {
  private readonly logger = new Logger(PLEventCalendarScanJob.name);
  private running = false;

  constructor(private readonly scanner: PLEventCalendarScanService) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'pl-event-calendar-scan' })
  async run(): Promise<void> {
    if (!calendarNotificationSwitches().inApp || this.running) return;
    this.running = true;
    try {
      await this.scanner.scan();
    } catch (error) {
      this.logger.error(`Calendar scan failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
