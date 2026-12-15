import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { SharedModule } from '../shared/shared.module';
import { ViewedTeamEmailServiceController } from './viewed-team-email-service.controller';
import { ViewedTeamEmailJob } from './viewed-team-email.job';
import { ViewedTeamEmailRunner } from './viewed-team-email.runner';
import { ViewedTeamEmailService } from './viewed-team-email.service';

/**
 * T2 "Viewed a team" (LAB-3625): the activation email that offers an intro to a team the member viewed on several days
 * last month, with its weekly cron and service route.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule],
  controllers: [ViewedTeamEmailServiceController],
  providers: [ViewedTeamEmailService, ViewedTeamEmailRunner, ViewedTeamEmailJob],
})
export class ViewedTeamEmailModule {}
