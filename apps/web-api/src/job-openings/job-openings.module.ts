import { Module, forwardRef } from '@nestjs/common';
import { JobOpeningSubmissionsService } from './job-opening-submissions.service';
import { JobSubmissionTelegramAlert } from './job-submission-telegram-alert';
import { IntroRequestTelegram } from '../intro-requests/intro-request-telegram';
import { JobOpeningsController } from './job-openings.controller';
import { JobOpeningsQueryService } from './job-openings-query.service';
import { JobOpeningsForYouService } from './job-openings-for-you.service';
import { JobOpeningsService } from './job-openings.service';
import { JobOpeningsServiceController } from './job-openings-service.controller';
import { JobOpeningsEnrichmentService } from './job-openings-enrichment.service';
import { JobOpeningsReferralService } from './job-openings-referral.service';
import { JobOpeningsApplicationService } from './job-openings-application.service';
import { JobOpeningsInterestService } from './job-openings-interest.service';
import { JobOpeningsSavedService } from './job-openings-saved.service';
import { JobOpeningsSignUpService } from './job-openings-sign-up.service';
import { SharedModule } from '../shared/shared.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MembersModule } from '../members/members.module';
import { IntegrationKeysModule } from '../integration-keys/integration-keys.module';
import { JobOpeningsIntegrationController } from './job-openings-integration.controller';
import { JobOpeningsIntegrationService } from './job-openings-integration.service';
import { MemberSignUpNotificationsModule } from '../member-sign-up-notifications/member-sign-up-notifications.module';

@Module({
  imports: [
    SharedModule,
    NotificationsModule,
    forwardRef(() => MembersModule),
    IntegrationKeysModule,
    MemberSignUpNotificationsModule,
  ],
  controllers: [JobOpeningsController, JobOpeningsServiceController, JobOpeningsIntegrationController],
  providers: [
    JobOpeningsQueryService,
    JobOpeningsForYouService,
    JobOpeningsService,
    JobOpeningsIntegrationService,
    JobOpeningsEnrichmentService,
    JobOpeningsReferralService,
    JobOpeningsApplicationService,
    JobOpeningsSignUpService,
    JobOpeningsInterestService,
    JobOpeningsSavedService,
    JobOpeningSubmissionsService,
    // LAB-3603 R10: the existing Telegram Asks transport, with no state of its own.
    IntroRequestTelegram,
    JobSubmissionTelegramAlert,
  ],
  exports: [
    JobOpeningsQueryService,
    JobOpeningsService,
    JobOpeningsEnrichmentService,
    JobOpeningsSavedService,
    JobOpeningsApplicationService,
    JobOpeningsInterestService,
    JobOpeningsReferralService,
    JobOpeningSubmissionsService,
  ],
})
export class JobOpeningsModule {}
