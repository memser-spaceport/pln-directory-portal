import { forwardRef, Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { MembersModule } from '../members/members.module';
import { MemberSignUpNotificationsModule } from '../member-sign-up-notifications/member-sign-up-notifications.module';
import { PartnerSignUpController } from './partner-sign-up.controller';
import { PartnerSignUpService } from './partner-sign-up.service';

@Module({
  imports: [SharedModule, forwardRef(() => MembersModule), MemberSignUpNotificationsModule],
  controllers: [PartnerSignUpController],
  providers: [PartnerSignUpService],
  exports: [PartnerSignUpService],
})
export class PartnerSignUpModule {}
