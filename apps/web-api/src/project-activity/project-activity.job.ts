import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ProjectActivityService } from './project-activity.service';

/** Mondays at 07:00 UTC, an hour after the team closure review, so team statuses are fresh. */
export const PROJECT_ACTIVITY_DEFAULT_CRON = '0 7 * * 1';

/** Case is ignored: the deploy passes the value as "True". */
export const isProjectActivityJobEnabled = () =>
  (process.env.PROJECT_ACTIVITY_JOB_ENABLED ?? '').trim().toLowerCase() === 'true';

/** Weekly project activity check (LAB-3709). Off unless PROJECT_ACTIVITY_JOB_ENABLED is "true". */
@Injectable()
export class ProjectActivityJob {
  private readonly logger = new Logger(ProjectActivityJob.name);

  constructor(private readonly activity: ProjectActivityService) {}

  @Cron(process.env.PROJECT_ACTIVITY_CRON || PROJECT_ACTIVITY_DEFAULT_CRON, {
    name: 'project-activity',
    timeZone: 'UTC',
  })
  async run(): Promise<void> {
    if (!isProjectActivityJobEnabled()) return;
    try {
      await this.activity.run();
    } catch (error) {
      this.logger.error(`Project activity check failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}
