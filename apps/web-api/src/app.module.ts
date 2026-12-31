import { AccessControlV2Module } from './access-control-v2/access-control-v2.module';
import { ArticlesModule } from './articles/articles.module';
import { BullModule } from '@nestjs/bull';
import { CacheModule, MiddlewareConsumer, Module, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { InternalServiceThrottlerGuard } from './guards/internal-service-throttler.guard';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { cacheModuleOptions } from './cache-module.options';
import { AppController } from './app.controller';
import { FundingStagesModule } from './funding-stages/funding-stages.module';
import { HealthModule } from './health/health.module';
import { ImagesModule } from './images/images.module';
import { IndustryTagsModule } from './industry-tags/industry-tags.module';
import { MyCacheInterceptor } from './interceptors/cache.interceptor';
import { ApplicationAddressInterceptor } from './teams/application-address.interceptor';
import { ConcealEntityIDInterceptor } from './interceptors/conceal-entity-id.interceptor';
import { LocationsModule } from './locations/locations.module';
import { LinkedInVerificationModule } from './linkedin-verification/linkedin-verification.module';
import { MembersModule } from './members/members.module';
import { CommunityAffiliationsModule } from './community-affiliations/community-affiliations.module';
import { MembershipSourcesModule } from './membership-sources/membership-sources.module';
import { ContentTypeMiddleware } from './middlewares/content-type.middleware';
import { AiAppSessionScopeMiddleware } from './ai-apps/ai-app-session-scope.middleware';
import { ParticipantsRequestModule } from './participants-request/participants-request.module';
import { SkillsModule } from './skills/skills.module';
import { TeamsModule } from './teams/teams.module';
import { TechnologiesModule } from './technologies/technologies.module';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { SharedModule } from './shared/shared.module';
import { LogException } from './filters/log-exception.filter';
import { OtpModule } from './otp/otp.module';
import { FaqModule } from './faq/faq.module';
import { ProjectsModule } from './projects/projects.module';
import { JoinRequestsModule } from './join-requests/join-requests.module';
import { FocusAreasModule } from './focus-areas/focus-areas.module';
import { PLEventsModule } from './pl-events/pl-events.module';
import { EmptyStringToNullInterceptor } from './interceptors/empty-string-to-null.interceptor';
import { OfficeHoursModule } from './office-hours/office-hours.module';
import { MemberFollowUpsModule } from './member-follow-ups/member-follow-ups.module';
import { MemberFeedbacksModule } from './member-feedbacks/member-feedbacks.module';
import { HuskyModule } from './husky/husky.module';
import { HuskySearchModule } from './husky/husky-search.module';
import { LabosAgentModule } from './labos-agent/labos-agent.module';
import { HomeModule } from './home/home.module';
import { InternalsModule } from './internals/internals.module';
import { MemberSubscriptionsModule } from './member-subscriptions/member-subscriptions.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AskModule } from './asks/asks.module';
import { MemberExperiencesModule } from './member-experiences/member-experiences.module';
import { MemberCvImportsModule } from './member-cv-imports/member-cv-imports.module';
import { EventsModule } from './events/events.module';
import { SearchModule } from './search/search.module';
import { OpenSearchModule } from './opensearch/opensearch.module';
import { RecommendationsModule } from './recommendations/recommendations.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { NotificationSettingsModule } from './notification-settings/notification-settings.module';
import { ProfileModule } from './profile/profile.module';
import { ForumModule } from './forum/forum.module';
import { MetricsController } from './metrics/metrics.controller';
import { MetricsMiddleware } from './metrics/metrics.interceptor';
import { UploadsService } from './uploads/uploads.service';
import { UploadsModule } from './uploads/uploads.module';
import { DemoDaysModule } from './demo-days/demo-days.module';
import { TeamPitchesModule } from './team-pitches/team-pitches.module';
import { SpvSpotlightsModule } from './spv-spotlights/spv-spotlights.module';
import { ContactSupportModule } from './contact-support/contact-support.module';
import { IntroRequestsModule } from './intro-requests/intro-requests.module';
import { TeamAdminRequestsModule } from './team-admin-requests/team-admin-requests.module';
import { TimeRequestsModule } from './time-requests/time-requests.module';
import { PushNotificationsModule } from './push-notifications/push-notifications.module';
import { WebSocketModule } from './websocket/websocket.module';
import { TeamEnrichmentModule } from './team-enrichment/team-enrichment.module';
import { MemberEnrichmentModule } from './member-enrichment/member-enrichment.module';
import { DealsModule } from './deals/deals.module';
import { DealRequestsModule } from './deal-requests/deal-requests.module';
import { ArticleRequestsModule } from './article-requests/article-requests.module';
import { JobOpeningsModule } from './job-openings/job-openings.module';
import { JobMatchModule } from './job-match/job-match.module';
import { TeamHiringModule } from './team-hiring/team-hiring.module';
import { CandidateAiSummariesModule } from './candidate-ai-summaries/candidate-ai-summaries.module';
import { CandidatePoolModule } from './candidate-pool/candidate-pool.module';
import { CandidatesLaunchEmailModule } from './candidates-launch-email/candidates-launch-email.module';
import { JobAlertsModule } from './job-alerts/job-alerts.module';
import { TeamNewsModule } from './team-news/team-news.module';
import { TeamFundingModule } from './team-funding/team-funding.module';
import { NetworkOverviewModule } from './network-overview/network-overview.module';
import { PlInfraMembersModule } from './pl-infra-members/pl-infra-members.module';
import { FeedModule } from './feed/feed.module';
import { FollowsModule } from './follows/follows.module';
import { MemberSignalsModule } from './member-signals/member-signals.module';
import { MemberInterestProfileModule } from './member-interest-profile/member-interest-profile.module';
import { AnonViewsModule } from './anon-views/anon-views.module';
import { TeamClosureReviewModule } from './team-closure-review/team-closure-review.module';
import { TeamActivityScorecardModule } from './team-activity-scorecard/team-activity-scorecard.module';
import { ProjectActivityModule } from './project-activity/project-activity.module';
import { JobBoardUnreadableModule } from './job-board-unreadable/job-board-unreadable.module';
import { InvestorOutreachModule } from './investor-outreach/investor-outreach.module';
import { PathfinderModule } from './pathfinder/pathfinder.module';
import { MasterProfileModule } from './master-profile/master-profile.module';
import { WarmIntrosV2Module } from './warm-intros-v2/warm-intros-v2.module';
import { InvestorListsModule } from './investor-lists/investor-lists.module';
import { FounderSourcingModule } from './founder-sourcing/founder-sourcing.module';
import { AffinityModule } from './affinity/affinity.module';
import { RoadmapModule } from './roadmap/roadmap.module';
import { AiAppsModule } from './ai-apps/ai-apps.module';
import { IntegrationKeysModule } from './integration-keys/integration-keys.module';
import { PartnerSignUpModule } from './partner-sign-up/partner-sign-up.module';
import { PartnerSignInModule } from './partner-sign-in/partner-sign-in.module';
import { AgentSessionsModule } from './agent-sessions/agent-sessions.module';
import { McpModule } from './mcp/mcp.module';
import { MemberInvitesModule } from './member-invites/member-invites.module';
import { ActivationEmailsModule } from './activation-emails/activation-emails.module';
import { TeamViewersModule } from './team-viewers/team-viewers.module';
import { NewRolesEmailModule } from './new-roles-email/new-roles-email.module';
import { MemberViewersModule } from './member-viewers/member-viewers.module';
import { ProfileSuggestionsModule } from './profile-suggestions/profile-suggestions.module';
import { ViewedTeamEmailModule } from './viewed-team-email/viewed-team-email.module';
import { TeamUpdateEmailModule } from './team-update-email/team-update-email.module';
import { ViewedMemberEmailModule } from './viewed-member-email/viewed-member-email.module';
import { LastSeenInterceptor } from './activation-emails/last-seen.interceptor';

@Module({
  controllers: [AppController, MetricsController],
  imports: [
    AccessControlV2Module,
    AnalyticsModule,
    ArticlesModule,
    ThrottlerModule.forRoot({
      ttl: 1,
      limit: 10,
    }),
    CacheModule.register<any>(cacheModuleOptions()),
    BullModule.forRoot({
      url: process.env.QUEUE_REDIS_WITH_TLS,
      redis: {
        tls: {
          rejectUnauthorized: false,
          requestCert: true,
        },
      },
      settings: {
        lockDuration: 20000,
      },
    }),
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    MembersModule,
    HealthModule,
    TeamsModule,
    IndustryTagsModule,
    ImagesModule,
    LinkedInVerificationModule,
    MembershipSourcesModule,
    CommunityAffiliationsModule,
    FundingStagesModule,
    SkillsModule,
    LocationsModule,
    TechnologiesModule,
    ParticipantsRequestModule,
    AdminModule,
    AuthModule,
    SharedModule,
    OtpModule,
    FaqModule,
    ProjectsModule,
    JoinRequestsModule,
    FocusAreasModule,
    PLEventsModule,
    OfficeHoursModule,
    MemberFollowUpsModule,
    MemberFeedbacksModule,
    HuskyModule,
    HuskySearchModule,
    LabosAgentModule,
    HomeModule,
    InternalsModule,
    MemberSubscriptionsModule,
    NotificationsModule,
    AskModule,
    EventsModule,
    MemberExperiencesModule,
    MemberCvImportsModule,
    SearchModule,
    OpenSearchModule,
    RecommendationsModule,
    NotificationSettingsModule,
    ProfileModule,
    ForumModule,
    UploadsModule,
    DemoDaysModule,
    TeamPitchesModule,
    SpvSpotlightsModule,
    ContactSupportModule,
    IntroRequestsModule,
    TeamAdminRequestsModule,
    TimeRequestsModule,
    PushNotificationsModule,
    WebSocketModule,
    TeamEnrichmentModule,
    MemberEnrichmentModule,
    DealsModule,
    DealRequestsModule,
    ArticleRequestsModule,
    JobOpeningsModule,
    JobMatchModule,
    TeamHiringModule,
    CandidatePoolModule,
    CandidateAiSummariesModule,
    JobAlertsModule,
    TeamNewsModule,
    TeamFundingModule,
    NetworkOverviewModule,
    PlInfraMembersModule,
    FeedModule,
    FollowsModule,
    MemberSignalsModule,
    MemberInterestProfileModule,
    TeamClosureReviewModule,
    TeamActivityScorecardModule,
    ProjectActivityModule,
    AnonViewsModule,
    JobBoardUnreadableModule,
    InvestorOutreachModule,
    PathfinderModule,
    MasterProfileModule,
    WarmIntrosV2Module,
    InvestorListsModule,
    FounderSourcingModule,
    AffinityModule,
    RoadmapModule,
    AiAppsModule,
    IntegrationKeysModule,
    PartnerSignUpModule,
    PartnerSignInModule,
    AgentSessionsModule,
    McpModule,
    MemberInvitesModule,
    ActivationEmailsModule,
    TeamViewersModule,
    NewRolesEmailModule,
    MemberViewersModule,
    ViewedTeamEmailModule,
    TeamUpdateEmailModule,
    CandidatesLaunchEmailModule,
    ViewedMemberEmailModule,
    ProfileSuggestionsModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: InternalServiceThrottlerGuard,
    },
    // Before the cache interceptor, which can answer a request without calling the next interceptor (LAB-3506).
    {
      provide: APP_INTERCEPTOR,
      useClass: LastSeenInterceptor,
    },
    // Before the cache interceptor too: it also has to see the answers that come from the cache (LAB-3818).
    {
      provide: APP_INTERCEPTOR,
      useClass: ApplicationAddressInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: MyCacheInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ConcealEntityIDInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: EmptyStringToNullInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: LogException,
    },
    UploadsService,
  ],
})
export class AppModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(ContentTypeMiddleware)
      .exclude(
        { path: 'v1/images', method: RequestMethod.POST },
        { path: 'v1/admin/images', method: RequestMethod.POST },
        { path: 'v1/service/images', method: RequestMethod.POST },
        { path: 'v1/integrations/events/images', method: RequestMethod.POST },
        { path: 'v1/uploads', method: RequestMethod.POST },
        { path: 'v1/ai-apps/deploy', method: RequestMethod.POST },
        { path: 'v1/ai-apps/draft', method: RequestMethod.POST },
        { path: 'v1/ai-apps/:uid', method: RequestMethod.PATCH },
        { path: 'v1/ai-apps/:uid/prd', method: RequestMethod.POST },
        { path: 'v1/demo-days/current/fundraising-profile/one-pager', method: RequestMethod.PUT },
        { path: 'v1/demo-days/current/fundraising-profile/video', method: RequestMethod.PUT },
        { path: 'v1/admin/demo-days/current/teams/:teamUid/fundraising-profile/one-pager', method: RequestMethod.PUT },
        { path: 'v1/admin/demo-days/current/teams/:teamUid/fundraising-profile/video', method: RequestMethod.PUT },
        {
          path: 'v1/demo-days/:demoDayUidOrSlug/teams/:teamUid/fundraising-profile/one-pager',
          method: RequestMethod.PUT,
        },
        { path: 'v1/demo-days/:demoDayUidOrSlug/teams/:teamUid/fundraising-profile/video', method: RequestMethod.PUT },
        { path: 'v1/demo-days/current/fundraising-profile/one-pager/preview', method: RequestMethod.POST },
        {
          path: 'v1/admin/demo-days/current/teams/:teamUid/fundraising-profile/one-pager/preview',
          method: RequestMethod.POST,
        },
        {
          path: 'v1/demo-days/:demoDayUidOrSlug/teams/:teamUid/fundraising-profile/one-pager/preview',
          method: RequestMethod.POST,
        },
        { path: 'v1/admin/teams/tiers/upload', method: RequestMethod.POST },
        { path: 'v1/team-pitches/:slugOrUid/profile/one-pager', method: RequestMethod.PUT },
        { path: 'v1/team-pitches/:slugOrUid/profile/one-pager/preview', method: RequestMethod.POST },
        { path: 'v1/team-pitches/:slugOrUid/profile/video', method: RequestMethod.PUT },
        { path: 'v1/members/:uid/cv-imports', method: RequestMethod.POST },
        { path: 'oauth/token', method: RequestMethod.POST },
        { path: 'oauth/revoke', method: RequestMethod.POST },
        { path: 'register', method: RequestMethod.POST },
        { path: 'mcp', method: RequestMethod.ALL },
        // A mail client's List-Unsubscribe one-click POST is form-encoded (RFC 8058, LAB-3506).
        { path: 'v1/activation-emails/stop', method: RequestMethod.POST },
        { path: 'v1/calendar-update-emails/stop', method: RequestMethod.POST }
      )
      .forRoutes(
        { path: '*', method: RequestMethod.POST },
        { path: '*', method: RequestMethod.PUT },
        { path: '*', method: RequestMethod.PATCH }
      );

    consumer
      .apply(AiAppSessionScopeMiddleware)
      .exclude(
        { path: 'v1/ai-apps/me', method: RequestMethod.GET },
        { path: 'v1/ai-apps/track', method: RequestMethod.POST },
        { path: 'v1/ai-apps/access-check', method: RequestMethod.GET }
      )
      .forRoutes({ path: '*', method: RequestMethod.ALL });

    consumer
      .apply(MetricsMiddleware)
      .exclude({ path: 'metrics', method: RequestMethod.ALL })
      .forRoutes({ path: '*', method: RequestMethod.ALL });

    // we can use .exclude() to exclude routes from the middleware (e.g. file upload endpoint)
  }
}
