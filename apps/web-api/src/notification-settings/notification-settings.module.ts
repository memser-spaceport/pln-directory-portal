import { forwardRef, Module } from '@nestjs/common';
import { NotificationSettingsController } from './notification-settings.controller';
import { NotificationSettingsServiceController } from './notification-settings-service.controller';
import { NotificationSettingsService } from './notification-settings.service';
import { SharedModule } from '../shared/shared.module';
import { MembersModule } from '../members/members.module';
import { RecommendationsModule } from '../recommendations/recommendations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { SuggestedCandidatesEmailPreferenceModule } from './suggested-candidates-email-preference.module';
import { ActivationEmailsCoreModule } from '../activation-emails/activation-emails-core.module';
import { CalendarUpdateEmailPreferenceService } from '../pl-events/calendar-update-email-preference.service';

@Module({
  imports: [
    SharedModule,
    AccessControlV2Module,
    SuggestedCandidatesEmailPreferenceModule,
    ActivationEmailsCoreModule,
    RecommendationsModule,
    forwardRef(() => MembersModule),
    forwardRef(() => NotificationsModule),
  ],
  controllers: [NotificationSettingsController, NotificationSettingsServiceController],
  // The calendar update email preference is Prisma-only: provided here, so this module does not import PLEventsModule.
  providers: [NotificationSettingsService, CalendarUpdateEmailPreferenceService],
  exports: [NotificationSettingsService],
})
export class NotificationSettingsModule {}
