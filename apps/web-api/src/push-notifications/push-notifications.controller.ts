import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ListNotificationsQuerySchema,
  MAX_NOTIFICATION_SEARCH_LENGTH,
} from 'libs/contracts/src/schema/push-notification-list';
import {
  MAX_NOTIFICATIONS_PER_READ,
  ReadNotificationsBodySchema,
  ReadNotificationsResponse,
} from 'libs/contracts/src/schema/push-notification-read';
import { appliedFilters, PushNotificationsService } from './push-notifications.service';
import { MembersService } from '../members/members.service';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { NoCache } from '../decorators/no-cache.decorator';

/**
 * Controller for managing push notifications for the current user.
 * All endpoints require authentication.
 */
@Controller('v1/push-notifications')
@UseGuards(UserTokenValidation)
export class PushNotificationsController {
  constructor(
    private readonly pushNotificationsService: PushNotificationsService,
    private readonly membersService: MembersService
  ) {}

  /**
   * Get push notifications for the current user.
   *
   * GET /v1/push-notifications
   * Query params:
   *   - limit: number (default 50)
   *   - offset: number (default 0)
   *   - unreadOnly: boolean (default false)
   *   - readOnly: boolean (default false), not together with unreadOnly
   *   - search: text in the title, the description or the category label, over all updates of the member
   */
  @Get()
  @NoCache()
  async getNotifications(
    @Req() req,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('readOnly') readOnly?: string,
    @Query('search') search?: string
  ) {
    const filters = ListNotificationsQuerySchema.safeParse({ unreadOnly, readOnly, search });
    if (!filters.success) {
      throw new BadRequestException(
        `Send unreadOnly or readOnly, not both, and one search of up to ${MAX_NOTIFICATION_SEARCH_LENGTH} characters`
      );
    }
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      return { notifications: [], total: 0, unreadCount: 0, applied: appliedFilters(filters.data) };
    }

    return this.pushNotificationsService.getForUser(member.uid, {
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
      ...filters.data,
    });
  }

  /**
   * Get unread notification count for the current user.
   *
   * GET /v1/push-notifications/unread-count
   */
  @Get('unread-count')
  async getUnreadCount(@Req() req) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      return { unreadCount: 0 };
    }

    const unreadCount = await this.pushNotificationsService.getUnreadCount(member.uid);
    return { unreadCount };
  }

  /**
   * Get all unread notification links for the current user.
   * Returns lightweight { uid, link } pairs for client-side matching.
   *
   * GET /v1/push-notifications/unread-links
   */
  @Get('unread-links')
  @NoCache()
  async getUnreadLinks(@Req() req) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      return { unreadLinks: [] };
    }

    const unreadLinks = await this.pushNotificationsService.getUnreadLinksForUser(member.uid);
    return { unreadLinks };
  }

  /**
   * Mark a notification as read.
   *
   * PATCH /v1/push-notifications/:uid/read
   */
  @Patch(':uid/read')
  async markAsRead(@Req() req, @Param('uid') uid: string) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      return { success: false };
    }

    const notification = await this.pushNotificationsService.markAsRead(uid, member.uid);
    return { success: !!notification, notification };
  }

  /**
   * Mark a list of notifications as read (LAB-3834). Ids of other people and unknown ids are left out of the answer.
   *
   * POST /v1/push-notifications/read
   */
  @Post('read')
  @HttpCode(200)
  async markManyAsRead(@Req() req, @Body() body: unknown): Promise<ReadNotificationsResponse> {
    const parsed = ReadNotificationsBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(`Send { uids }: 1 to ${MAX_NOTIFICATIONS_PER_READ} notification ids`);
    }
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      return { uids: [] };
    }

    return this.pushNotificationsService.markManyAsRead(parsed.data.uids, member.uid);
  }

  /**
   * Mark all notifications as read for the current user.
   *
   * POST /v1/push-notifications/mark-all-read
   */
  @Post('mark-all-read')
  async markAllAsRead(@Req() req) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      return { success: false };
    }

    return this.pushNotificationsService.markAllAsRead(member.uid);
  }

  /**
   * Delete a notification.
   *
   * DELETE /v1/push-notifications/:uid
   */
  @Delete(':uid')
  async deleteNotification(@Req() req, @Param('uid') uid: string) {
    const member = await this.membersService.findMemberByEmail(req.userEmail);
    if (!member) {
      return { success: false };
    }

    const notification = await this.pushNotificationsService.delete(uid, member.uid);
    return { success: !!notification };
  }
}
