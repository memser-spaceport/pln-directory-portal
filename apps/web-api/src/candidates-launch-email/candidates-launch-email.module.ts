import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { CandidatePoolModule } from '../candidate-pool/candidate-pool.module';
import { SharedModule } from '../shared/shared.module';
import { CandidatesLaunchEmailServiceController } from './candidates-launch-email-service.controller';
import { CandidatesLaunchEmailRunner } from './candidates-launch-email.runner';

/** The one-time Candidates launch email (LAB-3728) and its service route. The audience is in `candidate-pool`. */
@Module({
  imports: [SharedModule, ActivationEmailsModule, CandidatePoolModule],
  controllers: [CandidatesLaunchEmailServiceController],
  providers: [CandidatesLaunchEmailRunner],
})
export class CandidatesLaunchEmailModule {}
