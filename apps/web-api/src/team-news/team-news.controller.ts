import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { ZodError, ZodType } from 'zod';
import { apiTeamNews } from 'libs/contracts/src/lib/contract-team-news';
import {
  ApproveTeamNewsDefaultTagsRequestSchema,
  CreateTeamNewsDiscussionRequestSchema,
  RecordTeamNewsImpressionsRequestSchema,
  CreateTeamNewsPostRequestSchema,
  TeamNewsByTeamQueryParams,
  TeamNewsCountsRequestSchema,
  TeamNewsFollowSuggestionsQueryParams,
  TeamNewsListQueryParams,
  TeamNewsPopularQueryParams,
  TeamNewsRecentQueryParams,
  TeamNewsDigestPicksRequestSchema,
} from 'libs/contracts/src/schema/team-news';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { MembersService } from '../members/members.service';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { FORUM_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { FollowsService } from '../follows/follows.service';
import { TeamNewsQueryService } from './team-news-query.service';
import { TeamNewsService } from './team-news.service';
import { TeamNewsUpvotesService } from './team-news-upvotes.service';
import { TeamNewsSuggestionsService } from './team-news-suggestions.service';
import { TeamNewsImpressionsService } from './team-news-impressions.service';
import { NewsDefaultTagsService } from './news-default-tags.service';

const server = initNestServer(apiTeamNews);

@Controller()
export class TeamNewsController {
  private readonly logger = new Logger(TeamNewsController.name);

  constructor(
    private readonly teamNewsQueryService: TeamNewsQueryService,
    private readonly teamNewsService: TeamNewsService,
    private readonly teamNewsUpvotesService: TeamNewsUpvotesService,
    private readonly teamNewsSuggestionsService: TeamNewsSuggestionsService,
    private readonly teamNewsImpressionsService: TeamNewsImpressionsService,
    private readonly newsDefaultTagsService: NewsDefaultTagsService,
    private readonly membersService: MembersService,
    private readonly accessControl: AccessControlV2Service,
    private readonly followsService: FollowsService
  ) {}

  @Api(server.route.getTeamNews)
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async getTeamNews(@Req() request: Request & { userEmail?: string }) {
    const params = TeamNewsListQueryParams.parse(request.query);
    const { followed, memberUid } = await this.resolveViewerContext(request.userEmail);
    return this.teamNewsQueryService.listTeamNews(params, followed, memberUid);
  }

  @Api(server.route.getTeamNewsGrouped)
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async getTeamNewsGrouped(@Req() request: Request & { userEmail?: string }) {
    const params = TeamNewsListQueryParams.parse(request.query);
    const { followed, memberUid } = await this.resolveViewerContext(request.userEmail);
    return this.teamNewsQueryService.listGroupedByFocusArea(params, followed, memberUid);
  }

  @Api(server.route.getTeamNewsFilters)
  @NoCache()
  async getTeamNewsFilters(@Req() request: Request) {
    const params = TeamNewsListQueryParams.parse(request.query);
    return this.teamNewsQueryService.getFilters(params);
  }

  // Must stay above `getTeamNewsItem`: Nest registers routes in method order, and
  // `/team-news/:newsItemUid` would take `tags` as a news item uid (LAB-2998).
  @Api(server.route.getTeamNewsTags)
  @NoCache()
  async getTeamNewsTags() {
    return this.teamNewsQueryService.listNewsTags();
  }

  // Above `getTeamNewsItem`, for the same reason as `getTeamNewsTags`.
  @Api(server.route.getTeamNewsDefaultTags)
  @NoCache()
  @UseGuards(UserTokenValidation)
  async getTeamNewsDefaultTags(@Req() req: Request & { userEmail?: string }) {
    const member = await this.resolveMember(req);
    return this.newsDefaultTagsService.getDefaultTags(member.uid);
  }

  @Api(server.route.approveTeamNewsDefaultTags)
  @HttpCode(200)
  @UseGuards(UserTokenValidation)
  async approveTeamNewsDefaultTags(@Req() req: Request & { userEmail?: string }, @Body() body: unknown) {
    const parsed = ApproveTeamNewsDefaultTagsRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('tags must be a list of 1 or more news tag slugs');
    }
    const member = await this.resolveMember(req);
    return this.newsDefaultTagsService.answer(member.uid, parsed.data.tags, (tags) =>
      this.membersService.updatePreference(member.uid, { newsTags: tags })
    );
  }

  // The notification service pulls this at digest-cron time
  // to build the "Latest Network News" email section. Selection is by the
  // ingestion-time watermark window (sinceCreatedAt, untilCreatedAt].
  @Api(server.route.getTeamNewsRecent)
  @NoCache()
  async getTeamNewsRecent(@Req() request: Request) {
    const { sinceCreatedAt, untilCreatedAt, limit } = TeamNewsRecentQueryParams.parse(request.query);
    const toDate = (value?: string): Date | undefined => {
      if (!value) return undefined;
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? undefined : d;
    };
    return this.teamNewsQueryService.getRecentNews({
      sinceCreatedAt: toDate(sinceCreatedAt),
      untilCreatedAt: toDate(untilCreatedAt),
      limit,
    });
  }

  @Api(server.route.getTeamNewsDigestPicks)
  @NoCache()
  @UseGuards(ServiceAuthGuard)
  async getTeamNewsDigestPicks(@Body() body: unknown) {
    const { memberUids, sinceCreatedAt, untilCreatedAt, limit, frequency, lastShownLeadUid } = this.parse(
      TeamNewsDigestPicksRequestSchema,
      body
    );
    const toDate = (value?: string): Date | undefined => {
      if (!value) return undefined;
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? undefined : d;
    };
    return this.teamNewsQueryService.getDigestNewsPicks({
      memberUids,
      sinceCreatedAt: toDate(sinceCreatedAt),
      untilCreatedAt: toDate(untilCreatedAt),
      limit,
      frequency,
      lastShownLeadUid,
    });
  }

  // Drives the "new news" dot on the app header's Home button. No guard: the
  // answer carries no viewer context, and /home is partly public.
  //
  // @NoCache() is load-bearing, not copied from its siblings — the global
  // CacheModule ttl is 86400s (app.module.ts), and a day-stale timestamp would
  // mean news landing on Monday lights the dot on Tuesday. If this endpoint's
  // volume ever justifies caching, it needs its own short TTL, not the default.
  @Api(server.route.getTeamNewsLatest)
  @NoCache()
  async getTeamNewsLatest() {
    return this.teamNewsQueryService.getLatestCreatedAt();
  }

  @Api(server.route.getTeamNewsFollowSuggestions)
  @NoCache()
  @UseGuards(UserTokenValidation)
  async getTeamNewsFollowSuggestions(@Req() req: Request & { userEmail?: string }) {
    const { limit } = TeamNewsFollowSuggestionsQueryParams.parse(req.query);
    const member = await this.resolveMember(req);
    return this.teamNewsSuggestionsService.getFollowSuggestions(member.uid, limit);
  }

  @Api(server.route.getTeamNewsPopular)
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async getTeamNewsPopular(@Req() request: Request) {
    const params = TeamNewsPopularQueryParams.parse(request.query);
    return this.teamNewsQueryService.getPopular(params);
  }

  @Api(server.route.getTeamNewsByTeam)
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async getTeamNewsByTeam(@Param('teamUid') teamUid: string, @Req() request: Request & { userEmail?: string }) {
    const params = TeamNewsByTeamQueryParams.parse(request.query);
    const { followed, memberUid } = await this.resolveViewerContext(request.userEmail);
    return this.teamNewsQueryService.listTeamNewsByTeam(teamUid, params, followed, memberUid);
  }

  @Api(server.route.createTeamNewsPost)
  @UseGuards(UserTokenValidation)
  async createTeamNewsPost(
    @Param('teamUid') teamUid: string,
    @Body() body: unknown,
    @Req() req: Request & { userEmail?: string }
  ) {
    const validated = this.parse(CreateTeamNewsPostRequestSchema, body);
    const member = await this.resolveMember(req);
    const { uid } = await this.teamNewsService.createTeamPostedNews(teamUid, validated, {
      uid: member.uid,
      isDirectoryAdmin: member.isDirectoryAdmin,
      teamMemberRoles: member.teamMemberRoles,
    });
    const { followed, memberUid } = await this.resolveViewerContext(req.userEmail);
    const item = await this.teamNewsQueryService.getTeamNewsItemDto(uid, followed, memberUid);
    if (!item) {
      throw new NotFoundException(`TeamNewsItem ${uid} not found after create`);
    }
    return item;
  }

  @Api(server.route.getTeamNewsItem)
  @NoCache()
  @UseGuards(OptionalUserTokenCheckGuard)
  async getTeamNewsItem(@Param('newsItemUid') newsItemUid: string, @Req() request: Request & { userEmail?: string }) {
    const { followed, memberUid } = await this.resolveViewerContext(request.userEmail);
    const item = await this.teamNewsQueryService.getTeamNewsItemDto(newsItemUid, followed, memberUid);
    if (!item) {
      throw new NotFoundException(`TeamNewsItem ${newsItemUid} not found`);
    }
    return item;
  }

  @Api(server.route.upvoteTeamNews)
  @UseGuards(UserTokenValidation)
  async upvoteTeamNews(@Param('newsItemUid') newsItemUid: string, @Req() req: Request & { userEmail?: string }) {
    const member = await this.resolveMember(req);
    return this.teamNewsUpvotesService.upvote(member.uid, newsItemUid);
  }

  @Api(server.route.removeTeamNewsUpvote)
  @UseGuards(UserTokenValidation)
  async removeTeamNewsUpvote(@Param('newsItemUid') newsItemUid: string, @Req() req: Request & { userEmail?: string }) {
    const member = await this.resolveMember(req);
    return this.teamNewsUpvotesService.removeUpvote(member.uid, newsItemUid);
  }

  @Api(server.route.createTeamNewsDiscussion)
  @UseGuards(UserTokenValidation)
  async createTeamNewsDiscussion(
    @Param('newsItemUid') newsItemUid: string,
    @Body() body: unknown,
    @Req() req: Request & { userEmail?: string }
  ) {
    const validated = this.parse(CreateTeamNewsDiscussionRequestSchema, body);

    if (!req.userEmail) {
      throw new ForbiddenException('Authenticated user required to create a news-discussion link');
    }
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      this.logger.warn(`createTeamNewsDiscussion: authenticated email ${req.userEmail} not found as a member`);
      throw new ForbiddenException('Member not found');
    }

    // Gate the write on forum.write. The forum-post create that produced
    // this link is itself gated on forum.write upstream, so any honest
    // caller already has it; the check here defends against malicious
    // callers attempting to attach arbitrary forum topics to news items.
    const access = await this.accessControl.hasPermission(member.uid, FORUM_PERMISSIONS.WRITE);
    if (!access.allowed) {
      throw new ForbiddenException(`forum.write permission required to link a news item to a forum topic`);
    }

    return this.teamNewsService.createForumLink(newsItemUid, validated, member.uid, {
      isDirectoryAdmin: member.isDirectoryAdmin,
      teamMemberRoles: member.teamMemberRoles,
    });
  }

  // Intentionally unauthenticated — anonymous feed-card impressions must
  // count. Abuse protection is the existing app-wide ThrottlerGuard only.
  @Api(server.route.recordTeamNewsImpressions)
  async recordTeamNewsImpressions(@Body() body: unknown) {
    const { newsItemUids } = this.parse(RecordTeamNewsImpressionsRequestSchema, body);
    await this.teamNewsImpressionsService.recordImpressions(newsItemUids);
    return { success: true as const };
  }

  // Intentionally unauthenticated, for the same reason the counts are batched
  // rather than personalised: the number is identical for every viewer, signed
  // in or not. Abuse protection is the app-wide ThrottlerGuard only.
  //
  // @NoCache is a no-op on a POST — the cache interceptor short-circuits on
  // non-GET — but it is carried for consistency with POST /v1/feed/comments/counts,
  // whose shape this route mirrors. A GET would be CDN-cacheable; 200 uids do
  // not fit in a query string.
  @Api(server.route.getTeamNewsCounts)
  @NoCache()
  async getTeamNewsCounts(@Body() body: unknown) {
    const { teamUids } = this.parse(TeamNewsCountsRequestSchema, body);
    return this.teamNewsQueryService.getRecentCountsByTeam(teamUids);
  }

  // ts-rest hands the raw ZodError to Nest's default filter, which doesn't
  // recognise it as an HttpException and falls through to a 500 rather than a
  // 400. Route every contract-schema parse through here so an oversized batch
  // reads as the client error it is. Mirrors FeedController.parse.
  private parse<T>(schema: ZodType<T, any, any>, data: unknown): T {
    try {
      return schema.parse(data);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new BadRequestException(err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '));
      }
      throw err;
    }
  }

  private async resolveViewerContext(userEmail?: string): Promise<{ followed: Set<string>; memberUid?: string }> {
    if (!userEmail) {
      return { followed: new Set() };
    }
    const member = await this.membersService.findMemberByEmail(userEmail);
    if (!member) {
      return { followed: new Set() };
    }
    const followed = await this.followsService.getFollowedTeamUids(member.uid);
    return { followed, memberUid: member.uid };
  }

  private async resolveMember(req: Request & { userEmail?: string }) {
    if (!req.userEmail) {
      throw new ForbiddenException('Authenticated member required');
    }
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      this.logger.warn(`Team news request from authenticated email ${req.userEmail} that is not a member`);
      throw new ForbiddenException('Member not found');
    }
    return member;
  }
}
