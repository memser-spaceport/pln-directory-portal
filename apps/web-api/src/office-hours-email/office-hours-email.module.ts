import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { MemberViewersModule } from '../member-viewers/member-viewers.module';
import { SharedModule } from '../shared/shared.module';
import { OfficeHoursEmailServiceController } from './office-hours-email-service.controller';
import { OfficeHoursEmailJob } from './office-hours-email.job';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';

/**
 * F4 "Set up Office Hours" (LAB-3596): the activation email to team leads with no Office Hours whose profile gets
 * views, with its weekly cron and service route. The viewers come from M1's `MemberViewersService`.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, MemberViewersModule],
  controllers: [OfficeHoursEmailServiceController],
  providers: [OfficeHoursEmailRunner, OfficeHoursEmailJob],
})
export class OfficeHoursEmailModule {}
