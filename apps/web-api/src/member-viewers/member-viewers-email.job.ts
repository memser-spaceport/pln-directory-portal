import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { isM1Enabled, M1_DEFAULT_CRON } from './member-viewers.constants';
import { MemberViewersEmailRunner } from './member-viewers-email.runner';

/**
 * The weekly M1 run (LAB-3547). Off unless `ACTIVATION_M1_ENABLED=true`. Every pod fires it; in send mode the
 * LAB-3506 claim (per-member lock, the 7-day gap and the repeat window, LAB-3566) lets only one pod send to a member.
 */
@Injectable()
export class MemberViewersEmailJob {
  private readonly logger = new Logger(MemberViewersEmailJob.name);
  private running = false;

  constructor(private readonly runner: MemberViewersEmailRunner) {}

  @Cron(process.env.ACTIVATION_M1_CRON || M1_DEFAULT_CRON, { name: 'activation-m1-member-viewers', timeZone: 'UTC' })
  async run(): Promise<void> {
    if (!isM1Enabled()) {
      this.logger.log('M1 is off (ACTIVATION_M1_ENABLED is not true)');
      return;
    }
    if (this.running) {
      this.logger.warn('M1 run skipped: the previous run is still going');
      return;
    }
    this.running = true;
    try {
      await this.runner.run();
    } catch (error) {
      this.logger.error(`M1 run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
