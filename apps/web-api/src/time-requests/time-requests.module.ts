import { Module } from '@nestjs/common';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { PushNotificationsModule } from '../push-notifications/push-notifications.module';
import { SharedModule } from '../shared/shared.module';
import { TimeRequestsController } from './time-requests.controller';
import { TimeRequestsService } from './time-requests.service';

@Module({
  imports: [SharedModule, AccessControlV2Module, PushNotificationsModule],
  controllers: [TimeRequestsController],
  providers: [TimeRequestsService],
})
export class TimeRequestsModule {}
