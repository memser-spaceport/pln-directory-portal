import { BadRequestException, Body, Controller, HttpCode, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CalendarUpdateEmailsTokenRequestSchema,
  type CalendarUpdateEmailsLinkResponse,
} from 'libs/contracts/src/schema/calendar-update-emails';
import {
  CalendarEmailTokenPayload,
  emailShownForToken,
  verifyCalendarEmailStopToken,
} from '../activation-emails/activation-email-token.util';
import { NoCache } from '../decorators/no-cache.decorator';
import { CalendarLinkAction, CalendarUpdateEmailPreferenceService } from './calendar-update-email-preference.service';

/**
 * Public, unguarded: the signed token from a calendar email is the only credential (LAB-3751), as for the activation
 * emails' stop link. The token's scope says what it touches: every calendar email (the footer "Unsubscribe" and the
 * List-Unsubscribe header) or one calendar's ("Unsubscribe from X").
 *
 * `read` changes nothing, so a mail scanner that follows the link stops nothing; the FE page reads first and stops on
 * a click. `stop` also takes the token from the `token` query (a mail client's RFC 8058 one-click POST, form body
 * `List-Unsubscribe=One-Click`; the route is left out of the JSON-only middleware for that). No token: 400. Bad,
 * expired or another email's token (an activation one too): 401. Unknown member: 404. A repeat succeeds. `email` is
 * the member's current email only when it is the address the email went to.
 */
@ApiTags('Calendar update emails - Public')
@Controller('v1/calendar-update-emails')
export class CalendarUpdateEmailsPublicController {
  constructor(private readonly preference: CalendarUpdateEmailPreferenceService) {}

  @Post('read')
  @HttpCode(200)
  @NoCache()
  async read(@Body() body: unknown): Promise<CalendarUpdateEmailsLinkResponse> {
    return this.fromLink(body, undefined, 'read');
  }

  @Post('stop')
  @HttpCode(200)
  @NoCache()
  async stop(@Body() body: unknown, @Query('token') queryToken: unknown): Promise<CalendarUpdateEmailsLinkResponse> {
    return this.fromLink(body, queryToken, 'stop');
  }

  @Post('resume')
  @HttpCode(200)
  @NoCache()
  async resume(@Body() body: unknown): Promise<CalendarUpdateEmailsLinkResponse> {
    return this.fromLink(body, undefined, 'resume');
  }

  private async fromLink(
    body: unknown,
    queryToken: unknown,
    action: CalendarLinkAction
  ): Promise<CalendarUpdateEmailsLinkResponse> {
    const bodyToken = typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined;
    const fromBody = typeof bodyToken === 'string' && bodyToken.trim() !== '';
    const parsed = CalendarUpdateEmailsTokenRequestSchema.safeParse({ token: fromBody ? bodyToken : queryToken });
    if (!parsed.success) {
      throw new BadRequestException('token is required');
    }
    let payload: CalendarEmailTokenPayload;
    try {
      payload = verifyCalendarEmailStopToken(parsed.data.token);
    } catch (error) {
      throw new UnauthorizedException(error instanceof Error ? error.message : 'Invalid token');
    }
    const result = await this.preference.fromLink(payload.memberUid, payload.scope, action);
    // Only the address the email went to: a token from an old mailbox must not reveal the member's new email.
    return { ...result, email: emailShownForToken(result.email, payload) };
  }
}
