import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  HttpCode,
  Injectable,
  NotFoundException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CalendarEmailPreviewRequestSchema,
  type CalendarEmailPreviewResponse,
} from 'libs/contracts/src/schema/calendar-email-preview';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { PLEventCalendarEmailService } from './pl-event-calendar-email.service';
import { calendarEmailPreviewEnabled } from './pl-event-calendar-notifications.constants';

/** Before the auth guard, so that while the preview is off the answer is Nest's own 404 of an unknown route. */
@Injectable()
export class CalendarEmailPreviewEnabledGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (calendarEmailPreviewEnabled()) return true;
    const request = context.switchToHttp().getRequest();
    throw new NotFoundException(`Cannot ${request.method} ${request.url}`);
  }
}

@ApiTags('IRL events - Service')
@Controller('v1/service')
@UseGuards(CalendarEmailPreviewEnabledGuard, ServiceAuthGuard)
export class PLEventCalendarEmailPreviewController {
  constructor(private readonly emails: PLEventCalendarEmailService) {}

  /**
   * LAB-3751 (QA on feature envs): the calendar emails these members would get now, or at `at`, rendered. Sends and
   * writes nothing. 404 unless `EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED` is `true`, which must never be set on prod: the
   * emails hold the names of private calendars and live signed stop links.
   */
  @Post('calendar-emails/preview')
  @HttpCode(200)
  async preview(@Body() body?: unknown): Promise<CalendarEmailPreviewResponse> {
    const parsed = CalendarEmailPreviewRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(
        'memberUids must be 1 to 20 member uids; at an ISO time with an offset (2027-01-11T13:05:00Z), a real date in 2000 to 2100, when given; no other keys'
      );
    }
    const { memberUids, at } = parsed.data;
    return this.emails.preview(memberUids, at ? new Date(at) : undefined);
  }
}
