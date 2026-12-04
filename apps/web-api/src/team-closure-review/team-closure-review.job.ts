import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TeamClosureReviewService, isTeamClosureReviewJobEnabled } from './team-closure-review.service';

/** Weekly team closure review (LAB-3393). Off unless TEAM_CLOSURE_REVIEW_JOB_ENABLED is "true". */
@Injectable()
export class TeamClosureReviewJob {
  private readonly logger = new Logger(TeamClosureReviewJob.name);

  constructor(private readonly review: TeamClosureReviewService) {}

  @Cron(process.env.TEAM_CLOSURE_REVIEW_CRON || '0 6 * * 1', { name: 'team-closure-review', timeZone: 'UTC' })
  async run(): Promise<void> {
    if (!isTeamClosureReviewJobEnabled()) return;
    try {
      await this.review.runReview();
    } catch (error) {
      this.logger.error(`Team closure review failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}
