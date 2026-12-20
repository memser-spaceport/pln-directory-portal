import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
  UsePipes,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { StrictOptionalUserTokenCheckGuard, UserTokenCheckGuard } from '../guards/user-token-check.guard';
import { NoCache } from '../decorators/no-cache.decorator';
import { SubscribeDemoDayDto, DemoDaySubscriptionStatusResponseDto } from 'libs/contracts/src/schema';
import { NotificationServiceClient } from '../notifications/notification-service.client';
import { MembersService } from '../members/members.service';
import { extractTokenFromRequest } from '../utils/auth';
import { Request } from 'express';

@ApiTags('Demo Day Subscriptions')
@Controller('v1/demo-day-subscriptions')
export class DemoDaySubscriptionsController {
  constructor(
    private readonly notificationServiceClient: NotificationServiceClient,
    private readonly membersService: MembersService
  ) {}

  @Post('subscribe')
  @Throttle(5, 60)
  @UseGuards(StrictOptionalUserTokenCheckGuard)
  @UsePipes(ZodValidationPipe)
  @NoCache()
  async subscribeToDemoDay(@Body() body: SubscribeDemoDayDto, @Req() req: Request) {
    const token = extractTokenFromRequest(req);
    let memberId: string | undefined;

    try {
      const member = await this.membersService.findMemberFromEmail(body.email);
      memberId = member.uid;
    } catch (error) {
      // Member not found, continue without memberId
    }

    if (token && req['userEmail'] && body.email !== req['userEmail']) {
      throw new ForbiddenException('Email mismatch');
    }

    const subscriberData = {
      email: body.email,
      eventType: 'DEMO_DAY',
      name: body.name,
      memberId: memberId,
    };

    const result = await this.notificationServiceClient.createEventSubscriber(subscriberData);
    const adminUrl = process.env.DEMO_DAY_SUBSCRIBERS_ADMIN_URL;

    await this.notificationServiceClient.sendTelegramOutboxMessage({
      channelType: 'DEMO_DAY_SUBSCRIPTION',
      text: [
        'New Demo Day subscription',
        `Email: ${body.email}`,
        `Name: ${body.name ?? '-'}`,
        `MemberId: ${memberId ?? '-'}`,
        adminUrl ? `Admin panel: ${adminUrl}` : '-',
      ].join('\n'),
      meta: {
        email: body.email,
        name: body.name,
        memberId,
        source: 'demo-day-subscribe',
      },
    });

    return result;
  }

  @Get('subscription-status')
  @UseGuards(UserTokenCheckGuard)
  @NoCache()
  async getSubscriptionStatus(@Req() req: Request): Promise<DemoDaySubscriptionStatusResponseDto> {
    const checkEmail = req['userEmail'];
    if (!checkEmail) {
      throw new UnauthorizedException('Invalid Session. Please login and try again');
    }

    try {
      const subscriber = await this.notificationServiceClient.getEventSubscriberByEmailAndType(checkEmail, 'DEMO_DAY');
      return {
        subscribed: !!subscriber,
        email: checkEmail,
      };
    } catch (error) {
      return { subscribed: false, email: checkEmail };
    }
  }
}
