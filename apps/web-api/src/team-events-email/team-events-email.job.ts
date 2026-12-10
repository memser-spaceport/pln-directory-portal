import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { F3_DEFAULT_CRON, isF3Enabled } from './team-events-email.constants';
import { TeamEventsEmailRunner } from './team-events-email.runner';

/**
 * The weekly F3 run (LAB-3599). Off unless `ACTIVATION_F3_ENABLED=true`. Every pod fires it; in send mode the
 * LAB-3506 claim (per-member lock, the 7-day gap and the repeat window, LAB-3566) lets only one pod send to a lead.
 */
@Injectable()
export class TeamEventsEmailJob {
  private readonly logger = new Logger(TeamEventsEmailJob.name);
  private running = false;

  constructor(private readonly runner: TeamEventsEmailRunner) {}

  @Cron(process.env.ACTIVATION_F3_CRON || F3_DEFAULT_CRON, { name: 'activation-f3-team-events', timeZone: 'UTC' })
  async run(): Promise<void> {
    if (!isF3Enabled()) {
      this.logger.log('F3 is off (ACTIVATION_F3_ENABLED is not true)');
      return;
    }
    if (this.running) {
      this.logger.warn('F3 run skipped: the previous run is still going');
      return;
    }
    this.running = true;
    try {
      await this.runner.run();
    } catch (error) {
      this.logger.error(`F3 run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
