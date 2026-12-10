import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { SharedModule } from '../shared/shared.module';
import { TeamViewersModule } from '../team-viewers/team-viewers.module';
import { TeamEventsEmailServiceController } from './team-events-email-service.controller';
import { TeamEventsEmailJob } from './team-events-email.job';
import { TeamEventsEmailRunner } from './team-events-email.runner';
import { TeamEventsEmailService } from './team-events-email.service';

/**
 * F3 "Add events you're going to" (LAB-3599): the activation email to the leads of a team that lists no upcoming event,
 * its weekly cron and its service route.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, TeamViewersModule],
  controllers: [TeamEventsEmailServiceController],
  providers: [TeamEventsEmailService, TeamEventsEmailRunner, TeamEventsEmailJob],
})
export class TeamEventsEmailModule {}
