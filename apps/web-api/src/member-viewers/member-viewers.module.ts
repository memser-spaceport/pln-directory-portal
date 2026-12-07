import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { SharedModule } from '../shared/shared.module';
import { MemberViewersEmailJob } from './member-viewers-email.job';
import { MemberViewersEmailRunner } from './member-viewers-email.runner';
import { MemberViewersServiceController } from './member-viewers-service.controller';
import { MemberViewersController } from './member-viewers.controller';
import { MemberViewersService } from './member-viewers.service';

/**
 * M1 "Who viewed your profile" (LAB-3547): the viewers of a member profile (`MemberProfileViewDay`, LAB-3546), `GET
 * v1/members/:uid/viewers`, and the M1 activation email with its weekly cron and service route.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule],
  controllers: [MemberViewersController, MemberViewersServiceController],
  providers: [MemberViewersService, MemberViewersEmailRunner, MemberViewersEmailJob],
})
export class MemberViewersModule {}
