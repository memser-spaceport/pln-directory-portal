import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { ActivationEmailPreferenceService } from './activation-email-preference.service';
import { ProfileActivityService } from './profile-activity.service';

/**
 * Prisma-only part of activation emails (LAB-3506), so the member and team edit modules, the notification settings
 * and the app's `LastSeenInterceptor` can use it without importing the send: the preference and the activity
 * stamps (`lastSeenAt`, `profileUpdatedAt`).
 */
@Module({
  imports: [SharedModule],
  providers: [ActivationEmailPreferenceService, ProfileActivityService],
  exports: [ActivationEmailPreferenceService, ProfileActivityService],
})
export class ActivationEmailsCoreModule {}
