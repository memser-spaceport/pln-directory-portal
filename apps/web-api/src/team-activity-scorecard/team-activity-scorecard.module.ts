import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { JwtService } from '../utils/jwt/jwt.service';
import { TeamClosureReviewModule } from '../team-closure-review/team-closure-review.module';
import { TeamEnrichmentScrapingDogService } from '../team-enrichment/team-enrichment-scrapingdog.service';
import { TeamActivityAiService } from './team-activity-ai.service';
import { TeamActivityScorecardController } from './team-activity-scorecard.controller';
import { TeamActivityScorecardJob } from './team-activity-scorecard.job';
import { TeamActivityScorecardService } from './team-activity-scorecard.service';

@Module({
  imports: [SharedModule, TeamClosureReviewModule],
  controllers: [TeamActivityScorecardController],
  providers: [
    TeamActivityScorecardService,
    TeamActivityScorecardJob,
    TeamActivityAiService,
    TeamEnrichmentScrapingDogService,
    JwtService,
  ],
})
export class TeamActivityScorecardModule {}
