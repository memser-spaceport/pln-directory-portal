import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TEAM_FUNDING_ENRICHMENT_DEFAULT_CRON } from './team-funding.constants';
import { TeamFundingEnrichmentService } from './team-funding-enrichment.service';

@Injectable()
export class TeamFundingJob {
  private readonly logger = new Logger(TeamFundingJob.name);
  private isRunning = false;

  constructor(private readonly enrichment: TeamFundingEnrichmentService) {}

  get running(): boolean {
    return this.isRunning;
  }

  isEnabled(): boolean {
    return (process.env.IS_TEAM_FUNDING_ENRICHMENT_ENABLED?.toLowerCase() ?? 'false') === 'true';
  }

  @Cron(process.env.TEAM_FUNDING_ENRICHMENT_CRON || TEAM_FUNDING_ENRICHMENT_DEFAULT_CRON, {
    name: 'team-funding-enrichment',
    timeZone: 'UTC',
  })
  async runCron(): Promise<void> {
    if (!this.isEnabled()) {
      this.logger.log('Team funding enrichment is disabled via IS_TEAM_FUNDING_ENRICHMENT_ENABLED');
      return;
    }
    await this.runLocked();
  }

  async runLocked(
    options: { teamUid?: string } = {}
  ): Promise<{ started: boolean; processed: number; failed: number }> {
    if (this.isRunning) {
      this.logger.log('Team funding enrichment job already in progress, skipping this run');
      return { started: false, processed: 0, failed: 0 };
    }
    this.isRunning = true;
    this.logger.log('Starting team funding enrichment job');
    try {
      const result = await this.enrichment.run(options);
      this.logger.log(`Team funding enrichment job completed: ${result.processed} processed, ${result.failed} failed`);
      return { started: true, ...result };
    } finally {
      this.isRunning = false;
    }
  }
}
