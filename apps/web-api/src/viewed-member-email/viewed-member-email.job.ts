import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { T3_DEFAULT_CRON, isT3Enabled } from './viewed-member-email.constants';
import { ViewedMemberEmailRunner } from './viewed-member-email.runner';

/**
 * The weekly T3 run (LAB-3626). Off unless `ACTIVATION_T3_ENABLED=true`. Every pod fires it; in send mode the
 * LAB-3506 claim (per-member lock, the 7-day gap and once per viewed member) lets only one pod send to a member.
 */
@Injectable()
export class ViewedMemberEmailJob {
  private readonly logger = new Logger(ViewedMemberEmailJob.name);
  private running = false;

  constructor(private readonly runner: ViewedMemberEmailRunner) {}

  @Cron(process.env.ACTIVATION_T3_CRON || T3_DEFAULT_CRON, { name: 'activation-t3-viewed-member', timeZone: 'UTC' })
  async run(): Promise<void> {
    if (!isT3Enabled()) {
      this.logger.log('T3 is off (ACTIVATION_T3_ENABLED is not true)');
      return;
    }
    if (this.running) {
      this.logger.warn('T3 run skipped: the previous run is still going');
      return;
    }
    this.running = true;
    try {
      await this.runner.run();
    } catch (error) {
      this.logger.error(`T3 run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
