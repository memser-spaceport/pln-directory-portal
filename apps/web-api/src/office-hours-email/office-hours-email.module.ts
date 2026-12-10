import { Module } from '@nestjs/common';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { MemberViewersModule } from '../member-viewers/member-viewers.module';
import { SharedModule } from '../shared/shared.module';
import { OfficeHoursEmailServiceController } from './office-hours-email-service.controller';
import { OfficeHoursEmailJob } from './office-hours-email.job';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';

/**
 * F4 "Set up Office Hours" (LAB-3596): the activation email to team leads with no Office Hours whose profile gets
 * views, with its weekly cron and service route. The viewers come from M1's `MemberViewersService`, and the
 * `oh.supply.write` check from `AccessControlV2Service`.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, MemberViewersModule, AccessControlV2Module],
  controllers: [OfficeHoursEmailServiceController],
  providers: [OfficeHoursEmailRunner, OfficeHoursEmailJob],
})
export class OfficeHoursEmailModule {}
