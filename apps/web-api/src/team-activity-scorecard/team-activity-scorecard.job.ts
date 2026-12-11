import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { isActivityScorecardJobEnabled } from '../team-closure-review/team-closure-config';
import { TeamActivityScorecardService } from './team-activity-scorecard.service';

/** Weekly team activity scorecard (LAB-3567). Off unless TEAM_ACTIVITY_SCORECARD_JOB_ENABLED is "true". */
@Injectable()
export class TeamActivityScorecardJob {
  private readonly logger = new Logger(TeamActivityScorecardJob.name);

  constructor(private readonly scorecard: TeamActivityScorecardService) {}

  @Cron(process.env.TEAM_ACTIVITY_SCORECARD_CRON || '0 6 * * 2', { name: 'team-activity-scorecard', timeZone: 'UTC' })
  async run(): Promise<void> {
    if (!isActivityScorecardJobEnabled()) return;
    try {
      await this.scorecard.run();
    } catch (error) {
      this.logger.error(`Team activity scorecard failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}
