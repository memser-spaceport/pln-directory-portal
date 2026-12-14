import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { JwtService } from '../utils/jwt/jwt.service';
import { TeamClosureReviewController } from './team-closure-review.controller';
import { TeamClosureReviewJob } from './team-closure-review.job';
import { TeamClosureReviewService } from './team-closure-review.service';

@Module({
  imports: [SharedModule],
  controllers: [TeamClosureReviewController],
  providers: [TeamClosureReviewService, TeamClosureReviewJob, JwtService],
  exports: [TeamClosureReviewService],
})
export class TeamClosureReviewModule {}
