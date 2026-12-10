import { Module } from '@nestjs/common';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { SharedModule } from '../shared/shared.module';
import { ViewedMemberEmailServiceController } from './viewed-member-email-service.controller';
import { ViewedMemberEmailJob } from './viewed-member-email.job';
import { ViewedMemberEmailRunner } from './viewed-member-email.runner';
import { ViewedMemberEmailService } from './viewed-member-email.service';

/**
 * T2 "Viewed a member" (LAB-3600): the activation email to a member who opened another member from a team page about a
 * month ago and did not come back to them, with its weekly cron and service route. The `oh.demand.read` check comes
 * from `AccessControlV2Service`.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, AccessControlV2Module],
  controllers: [ViewedMemberEmailServiceController],
  providers: [ViewedMemberEmailService, ViewedMemberEmailRunner, ViewedMemberEmailJob],
})
export class ViewedMemberEmailModule {}
