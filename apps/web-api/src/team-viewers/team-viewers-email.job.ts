import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { F1_CRON_TIME_ZONE, F1_DEFAULT_CRON, isF1Enabled } from './team-viewers.constants';
import { TeamViewersEmailRunner } from './team-viewers-email.runner';

/**
 * The weekly F1 run (LAB-3504). Off unless `ACTIVATION_F1_ENABLED=true`. Every pod fires it; in send mode the
 * LAB-3506 claim (per-member lock, the 7-day gap and the repeat window, LAB-3566) lets only one pod send to a lead.
 */
@Injectable()
export class TeamViewersEmailJob {
  private readonly logger = new Logger(TeamViewersEmailJob.name);
  private running = false;

  constructor(private readonly runner: TeamViewersEmailRunner) {}

  @Cron(process.env.ACTIVATION_F1_CRON || F1_DEFAULT_CRON, {
    name: 'activation-f1-team-viewers',
    timeZone: F1_CRON_TIME_ZONE,
  })
  async run(): Promise<void> {
    if (!isF1Enabled()) {
      this.logger.log('F1 is off (ACTIVATION_F1_ENABLED is not true)');
      return;
    }
    if (this.running) {
      this.logger.warn('F1 run skipped: the previous run is still going');
      return;
    }
    this.running = true;
    try {
      await this.runner.run();
    } catch (error) {
      this.logger.error(`F1 run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
