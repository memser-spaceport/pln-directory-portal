import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { CandidateAiSummariesService } from './candidate-ai-summaries.service';
import { CandidateAiSummariesTriggers } from './candidate-ai-summaries.triggers';

/** Imports no members, CV or candidate pool module: they reach it by an event, which keeps it out of their cycle. */
@Module({
  imports: [SharedModule],
  providers: [CandidateAiSummariesService, CandidateAiSummariesTriggers],
  exports: [CandidateAiSummariesService],
})
export class CandidateAiSummariesModule {}
