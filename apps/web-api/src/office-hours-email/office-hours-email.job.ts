import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { F4_DEFAULT_CRON, isF4Enabled } from './office-hours-email.constants';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';

/**
 * The weekly F4 run (LAB-3596). Off unless `ACTIVATION_F4_ENABLED=true`. Every pod fires it; in send mode the
 * LAB-3506 claim (per-member lock, the 7-day gap and the repeat window, LAB-3566) lets only one pod send to a member.
 */
@Injectable()
export class OfficeHoursEmailJob {
  private readonly logger = new Logger(OfficeHoursEmailJob.name);
  private running = false;

  constructor(private readonly runner: OfficeHoursEmailRunner) {}

  @Cron(process.env.ACTIVATION_F4_CRON || F4_DEFAULT_CRON, { name: 'activation-f4-office-hours', timeZone: 'UTC' })
  async run(): Promise<void> {
    if (!isF4Enabled()) {
      this.logger.log('F4 is off (ACTIVATION_F4_ENABLED is not true)');
      return;
    }
    if (this.running) {
      this.logger.warn('F4 run skipped: the previous run is still going');
      return;
    }
    this.running = true;
    try {
      await this.runner.run();
    } catch (error) {
      this.logger.error(`F4 run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
