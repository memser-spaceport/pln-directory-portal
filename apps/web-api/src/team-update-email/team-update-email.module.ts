import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { AddDealEmailModule } from '../add-deal-email/add-deal-email.module';
import { OfficeHoursEmailModule } from '../office-hours-email/office-hours-email.module';
import { SharedModule } from '../shared/shared.module';
import { TeamEventsEmailModule } from '../team-events-email/team-events-email.module';
import { TeamViewersModule } from '../team-viewers/team-viewers.module';
import { TeamUpdateEmailServiceController } from './team-update-email-service.controller';
import { TeamUpdateEmailJob } from './team-update-email.job';
import { TeamUpdateEmailRunner } from './team-update-email.runner';

/**
 * The "update your team" email to team leads (LAB-3606), its weekly cron and its service route. The viewers and the lead
 * rule come from F1 (`TeamViewersModule`); the deal, events and Office Hours rows from the F2, F3 and F4 rules.
 */
@Module({
  imports: [
    SharedModule,
    ActivationEmailsModule,
    TeamViewersModule,
    AddDealEmailModule,
    TeamEventsEmailModule,
    OfficeHoursEmailModule,
  ],
  controllers: [TeamUpdateEmailServiceController],
  providers: [TeamUpdateEmailRunner, TeamUpdateEmailJob],
})
export class TeamUpdateEmailModule {}
