import { BadRequestException, Body, Controller, HttpCode, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CalendarUpdateEmailsTokenRequestSchema,
  type CalendarUpdateEmailsLinkResponse,
} from 'libs/contracts/src/schema/calendar-update-emails';
import { emailShownForToken, verifyCalendarUpdateEmailStopToken } from '../activation-emails/activation-email-token.util';
import { NoCache } from '../decorators/no-cache.decorator';
import { CalendarUpdateEmailPreferenceService } from './calendar-update-email-preference.service';

/**
 * Public, unguarded: the signed token from a calendar update email is the only credential (LAB-3751), as for the
 * activation emails' stop link.
 *
 * `stop` takes the token from the JSON body (the FE stop page) or from the `token` query (a mail client's RFC 8058
 * List-Unsubscribe one-click POST, form body `List-Unsubscribe=One-Click`; the route is left out of the JSON-only
 * middleware for that). No token: 400. Bad, expired or another email's token (an activation one too): 401. Unknown
 * member: 404. A repeat succeeds. `email` is the member's current email only when it is the address the email went to.
 */
@ApiTags('Calendar update emails - Public')
@Controller('v1/calendar-update-emails')
export class CalendarUpdateEmailsPublicController {
  constructor(private readonly preference: CalendarUpdateEmailPreferenceService) {}

  @Post('stop')
  @HttpCode(200)
  @NoCache()
  async stop(@Body() body: unknown, @Query('token') queryToken: unknown): Promise<CalendarUpdateEmailsLinkResponse> {
    return this.fromLink(body, queryToken, false);
  }

  @Post('resume')
  @HttpCode(200)
  @NoCache()
  async resume(@Body() body: unknown, @Query('token') queryToken: unknown): Promise<CalendarUpdateEmailsLinkResponse> {
    return this.fromLink(body, queryToken, true);
  }

  private async fromLink(body: unknown, queryToken: unknown, enabled: boolean): Promise<CalendarUpdateEmailsLinkResponse> {
    const bodyToken = typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined;
    const fromBody = typeof bodyToken === 'string' && bodyToken.trim() !== '';
    const parsed = CalendarUpdateEmailsTokenRequestSchema.safeParse({ token: fromBody ? bodyToken : queryToken });
    if (!parsed.success) {
      throw new BadRequestException('token is required');
    }
    let payload: ReturnType<typeof verifyCalendarUpdateEmailStopToken>;
    try {
      payload = verifyCalendarUpdateEmailStopToken(parsed.data.token);
    } catch (error) {
      throw new UnauthorizedException(error instanceof Error ? error.message : 'Invalid token');
    }
    const result = await this.preference.change(payload.memberUid, enabled);
    // Only the address the email went to: a token from an old mailbox must not reveal the member's new email.
    return {
      email: emailShownForToken(result.email, payload),
      calendarUpdateEmailsEnabled: result.calendarUpdateEmailsEnabled,
    };
  }
}
