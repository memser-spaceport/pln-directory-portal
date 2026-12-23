import { forwardRef, Module } from '@nestjs/common';
import { PLEventsController } from './pl-events.controller';
import { PLEventLocationsService } from './pl-event-locations.service';
import { PLEventsService } from './pl-events.service';
import { PLEventGuestsService } from './pl-event-guests.service';
import { MembersModule } from '../members/members.module';
import { JwtService } from '../utils/jwt/jwt.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { MemberSubscriptionsModule } from '../member-subscriptions/member-subscriptions.module';
import { PLEventSyncService } from './pl-event-sync.service';
import { AuthModule } from '../auth/auth.module';
import { TeamsModule } from '../teams/teams.module';
import { AdminModule } from '../admin/admin.module';
import { PLEventLocationAssociationService } from './pl-event-location-association.service';
import { PushNotificationsModule } from '../push-notifications/push-notifications.module';
import { IrlGatheringPushCandidatesService } from './push/irl-gathering-push-candidates.service';
import { IrlGatheringPushNotificationsJob } from './push/irl-gathering-push-notifications.job';
import { PLEventAssociationService } from './pl-event-association.service';
import { EventsModule } from '../events/events.module';
import {IrlGatheringPushConfigService} from "./push/irl-gathering-push-config.service";
import {IrlGatheringPushConfigController} from "./push/irl-gathering-push-config.controller";
import {IrlGatheringPushNotificationsController} from "./push/irl-gathering-push-notifications.controller";
import { IrlGatheringPushNotificationsProcessor } from './push/irl-gathering-push-notifications.processor';
import { RbacModule } from '../rbac/rbac.module';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { ProfileEventsController } from './profile-events.controller';
import { ProfileEventsService } from './profile-events.service';
import { TeamEventAttendanceController } from './team-event-attendance.controller';
import { TeamEventAttendanceService } from './team-event-attendance.service';
import { PLEventSubmissionsController } from './pl-event-submissions.controller';
import { PLEventWriteService } from './pl-event-write.service';
import { PLEventFormHelpersController } from './pl-event-form-helpers.controller';
import { PLEventFormHelpersService } from './pl-event-form-helpers.service';
import { PLEventHostSuggestionsService } from './pl-event-host-suggestions.service';
import { PLEventCurationController } from './pl-event-curation.controller';
import { PLEventCurationService } from './pl-event-curation.service';
import { PLEventContributorsController } from './pl-event-contributors.controller';
import { PLEventContributorsService } from './pl-event-contributors.service';
import { PLEventCalendarsController } from './pl-event-calendars.controller';
import { PLEventCalendarsService } from './pl-event-calendars.service';
import { PLEventCalendarScanJob } from './pl-event-calendar-scan.job';
import { PLEventCalendarScanService } from './pl-event-calendar-scan.service';
import { PLEventCalendarEmailJob } from './pl-event-calendar-email.job';
import { PLEventCalendarEmailService } from './pl-event-calendar-email.service';
import { PLEventCalendarEmailSender } from './pl-event-calendar-email-sender';
import { PLEventCalendarEmailPreviewController } from './pl-event-calendar-email-preview.controller';
import { CalendarUpdateEmailPreferenceService } from './calendar-update-email-preference.service';
import { CalendarUpdateEmailsPublicController } from './calendar-update-emails-public.controller';
import { PLEventHostLinksBackfillController } from './pl-event-host-links-backfill.controller';
import { PLEventHostLinksBackfillService } from './pl-event-host-links-backfill.service';
import { IntegrationKeysModule } from '../integration-keys/integration-keys.module';
import { ImagesModule } from '../images/images.module';
import { EnvSeedCalendarEmailsService } from './env-seed-calendar-emails.service';
import { ActivationEmailsCoreModule } from '../activation-emails/activation-emails-core.module';

@Module({
  controllers: [
    // Before PLEventsController: their static paths (/v1/irl/events/mine, /places, /hosts, /facets) must be matched
    // before /v1/irl/events/:uid.
    PLEventSubmissionsController,
    PLEventFormHelpersController,
    PLEventCurationController,
    PLEventContributorsController,
    PLEventCalendarsController,
    PLEventsController,
    ProfileEventsController,
    TeamEventAttendanceController,
    IrlGatheringPushConfigController,
    IrlGatheringPushNotificationsController,
    PLEventHostLinksBackfillController,
    CalendarUpdateEmailsPublicController,
    PLEventCalendarEmailPreviewController,
  ],
  providers: [
    PLEventsService,
    PLEventLocationsService,
    PLEventGuestsService,
    IrlGatheringPushConfigService,
    JwtService,
    PLEventSyncService,
    PLEventLocationAssociationService,
    IrlGatheringPushCandidatesService,
    IrlGatheringPushNotificationsJob,
    IrlGatheringPushNotificationsProcessor,
    PLEventAssociationService,
    ProfileEventsService,
    TeamEventAttendanceService,
    PLEventWriteService,
    PLEventFormHelpersService,
    PLEventHostSuggestionsService,
    PLEventCurationService,
    PLEventContributorsService,
    PLEventCalendarsService,
    PLEventCalendarScanService,
    PLEventCalendarScanJob,
    PLEventCalendarEmailService,
    PLEventCalendarEmailSender,
    PLEventCalendarEmailJob,
    CalendarUpdateEmailPreferenceService,
    PLEventHostLinksBackfillService,
    // FEATURE-ENV ONLY, never merge.
    EnvSeedCalendarEmailsService,
  ],
  exports: [
    PLEventsService,
    PLEventLocationsService,
    PLEventGuestsService,
    PLEventLocationAssociationService,
    PLEventAssociationService,
    PLEventWriteService,
    PLEventSyncService,
  ],
  imports: [
    ActivationEmailsCoreModule,
    forwardRef(() => MembersModule),
    forwardRef(() => AdminModule),
    forwardRef(() => NotificationsModule),
    MemberSubscriptionsModule,
    forwardRef(() => AuthModule),
    forwardRef(() => TeamsModule),
    forwardRef(() => EventsModule),
    forwardRef(() => PushNotificationsModule),
    RbacModule,
    AccessControlV2Module,
    IntegrationKeysModule,
    ImagesModule,
  ],
})
export class PLEventsModule {}
