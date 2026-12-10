import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { SharedModule } from '../shared/shared.module';
import { TeamViewersModule } from '../team-viewers/team-viewers.module';
import { AddDealEmailServiceController } from './add-deal-email-service.controller';
import { AddDealEmailRunner } from './add-deal-email.runner';

/**
 * F2 "Add a deal" (LAB-3598): the activation email to the leads of network teams with a product and no deal, and its
 * service route. No cron: it is a one-off run. The leads come from the F1 runner.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, TeamViewersModule],
  controllers: [AddDealEmailServiceController],
  providers: [AddDealEmailRunner],
})
export class AddDealEmailModule {}
