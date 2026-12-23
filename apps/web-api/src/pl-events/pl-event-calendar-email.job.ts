import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CALENDAR_EMAIL_SCHEDULE, calendarEmailMode } from './pl-event-calendar-notifications.constants';
import { PLEventCalendarEmailService } from './pl-event-calendar-email.service';

/**
 * The calendar emails (LAB-3751): right away every minute (`EVENT_CALENDAR_INSTANT_EMAIL_CRON`), and the combined and
 * weekly emails every hour (`EVENT_CALENDAR_EMAIL_CRON`). Every pod fires them; the advisory lock lets one claim, and
 * the member + send key claim lets each email go once. Off, they touch no table.
 */
@Injectable()
export class PLEventCalendarEmailJob {
  private readonly logger = new Logger(PLEventCalendarEmailJob.name);
  private running = { instant: false, hourly: false };

  constructor(private readonly emails: PLEventCalendarEmailService) {}

  @Cron(process.env.EVENT_CALENDAR_INSTANT_EMAIL_CRON || CALENDAR_EMAIL_SCHEDULE.instant.cron, {
    name: 'pl-event-calendar-email-instant',
    timeZone: CALENDAR_EMAIL_SCHEDULE.instant.timeZone,
  })
  runInstant(): Promise<void> {
    return this.guarded('instant', () => this.emails.runInstant());
  }

  @Cron(process.env.EVENT_CALENDAR_EMAIL_CRON || CALENDAR_EMAIL_SCHEDULE.hourly.cron, {
    name: 'pl-event-calendar-email-hourly',
    timeZone: CALENDAR_EMAIL_SCHEDULE.hourly.timeZone,
  })
  runHourly(): Promise<void> {
    return this.guarded('hourly', () => this.emails.runHourly());
  }

  private async guarded(kind: 'instant' | 'hourly', run: () => Promise<unknown>): Promise<void> {
    if (calendarEmailMode() === 'off' || this.running[kind]) return;
    this.running[kind] = true;
    try {
      await run();
    } catch (error) {
      this.logger.error(`Calendar email ${kind} run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running[kind] = false;
    }
  }
}
