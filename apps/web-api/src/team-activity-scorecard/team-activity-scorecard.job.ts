import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { isActivityScorecardJobEnabled } from '../team-closure-review/team-closure-config';
import { TeamActivityScorecardService } from './team-activity-scorecard.service';

/** Default schedule: 06:00 UTC on the 1st of each month. */
export const TEAM_ACTIVITY_SCORECARD_DEFAULT_CRON = '0 6 1 * *';

/** Monthly team activity scorecard (LAB-3567). Off unless TEAM_ACTIVITY_SCORECARD_JOB_ENABLED is "true". */
@Injectable()
export class TeamActivityScorecardJob {
  private readonly logger = new Logger(TeamActivityScorecardJob.name);

  constructor(private readonly scorecard: TeamActivityScorecardService) {}

  @Cron(process.env.TEAM_ACTIVITY_SCORECARD_CRON || TEAM_ACTIVITY_SCORECARD_DEFAULT_CRON, {
    name: 'team-activity-scorecard',
    timeZone: 'UTC',
  })
  async run(): Promise<void> {
    if (!isActivityScorecardJobEnabled()) return;
    try {
      await this.scorecard.run();
    } catch (error) {
      this.logger.error(`Team activity scorecard failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}
