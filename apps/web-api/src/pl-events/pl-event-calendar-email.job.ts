import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CALENDAR_EMAIL_SCHEDULE, calendarEmailMode } from './pl-event-calendar-notifications.constants';
import { PLEventCalendarEmailService } from './pl-event-calendar-email.service';

/**
 * The daily calendar update email (LAB-3751), at 14:00 UTC unless `EVENT_CALENDAR_EMAIL_CRON` says otherwise. Every pod
 * fires it; the advisory lock lets one claim, and the day row lets a member get one a day. Off, it touches no table.
 */
@Injectable()
export class PLEventCalendarEmailJob {
  private readonly logger = new Logger(PLEventCalendarEmailJob.name);
  private running = false;

  constructor(private readonly emails: PLEventCalendarEmailService) {}

  @Cron(process.env.EVENT_CALENDAR_EMAIL_CRON || CALENDAR_EMAIL_SCHEDULE.cron, {
    name: 'pl-event-calendar-email',
    timeZone: CALENDAR_EMAIL_SCHEDULE.timeZone,
  })
  async run(): Promise<void> {
    if (calendarEmailMode() === 'off' || this.running) return;
    this.running = true;
    try {
      await this.emails.run();
    } catch (error) {
      this.logger.error(`Calendar update email run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
