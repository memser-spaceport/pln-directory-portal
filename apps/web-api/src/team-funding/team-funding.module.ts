import { Module, forwardRef } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { TeamsModule } from '../teams/teams.module';
import { TeamFundingAiService } from './team-funding-ai.service';
import { TeamFundingController } from './team-funding.controller';
import { TeamFundingEnrichmentService } from './team-funding-enrichment.service';
import { TeamFundingJob } from './team-funding.job';
import { TeamFundingQueryService } from './team-funding-query.service';
import { TeamFundingServiceController } from './team-funding-service.controller';

@Module({
  imports: [SharedModule, forwardRef(() => TeamsModule)],
  controllers: [TeamFundingController, TeamFundingServiceController],
  providers: [TeamFundingQueryService, TeamFundingEnrichmentService, TeamFundingAiService, TeamFundingJob],
  exports: [TeamFundingQueryService, TeamFundingEnrichmentService, TeamFundingJob],
})
export class TeamFundingModule {}
