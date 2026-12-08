import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { isJ3Enabled, J3_DEFAULT_CRON } from './new-roles-email.constants';
import { NewRolesEmailRunner } from './new-roles-email.runner';

/**
 * The weekly J3 run (LAB-3505). Off unless `ACTIVATION_J3_ENABLED=true`. Every pod fires it; in send mode the
 * LAB-3506 claim (per-member lock, the 7-day gap and the repeat window, LAB-3566) lets only one pod send to a member.
 */
@Injectable()
export class NewRolesEmailJob {
  private readonly logger = new Logger(NewRolesEmailJob.name);
  private running = false;

  constructor(private readonly runner: NewRolesEmailRunner) {}

  @Cron(process.env.ACTIVATION_J3_CRON || J3_DEFAULT_CRON, { name: 'activation-j3-new-roles', timeZone: 'UTC' })
  async run(): Promise<void> {
    if (!isJ3Enabled()) {
      this.logger.log('J3 is off (ACTIVATION_J3_ENABLED is not true)');
      return;
    }
    if (this.running) {
      this.logger.warn('J3 run skipped: the previous run is still going');
      return;
    }
    this.running = true;
    try {
      await this.runner.run();
    } catch (error) {
      this.logger.error(`J3 run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
