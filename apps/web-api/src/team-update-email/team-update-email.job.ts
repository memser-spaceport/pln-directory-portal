import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  isTeamUpdateEnabled,
  TEAM_UPDATE_CRON_TIME_ZONE,
  TEAM_UPDATE_DEFAULT_CRON,
} from './team-update-email.constants';
import { TeamUpdateEmailRunner } from './team-update-email.runner';

/**
 * The weekly "update your team" run (LAB-3606). Off unless `ACTIVATION_TEAM_UPDATE_ENABLED=true`. Every pod fires it; in
 * send mode the claim (per-member lock, the 7-day gap and the repeat window) lets only one pod send to a lead.
 */
@Injectable()
export class TeamUpdateEmailJob {
  private readonly logger = new Logger(TeamUpdateEmailJob.name);
  private running = false;

  constructor(private readonly runner: TeamUpdateEmailRunner) {}

  @Cron(process.env.ACTIVATION_TEAM_UPDATE_CRON || TEAM_UPDATE_DEFAULT_CRON, {
    name: 'activation-team-update',
    timeZone: TEAM_UPDATE_CRON_TIME_ZONE,
  })
  async run(): Promise<void> {
    if (!isTeamUpdateEnabled()) {
      this.logger.log('team-update is off (ACTIVATION_TEAM_UPDATE_ENABLED is not true)');
      return;
    }
    if (this.running) {
      this.logger.warn('team-update run skipped: the previous run is still going');
      return;
    }
    this.running = true;
    try {
      await this.runner.run();
    } catch (error) {
      this.logger.error(`team-update run failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
