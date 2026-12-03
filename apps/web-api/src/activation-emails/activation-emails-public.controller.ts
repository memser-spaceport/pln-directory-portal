import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Logger,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ActivationEmailsTokenRequestSchema,
  type ActivationEmailsLinkResponse,
} from 'libs/contracts/src/schema/activation-emails';
import { AnalyticsService } from '../analytics/service/analytics.service';
import { NoCache } from '../decorators/no-cache.decorator';
import { ActivationEmailPreferenceService } from './activation-email-preference.service';
import {
  emailShownForToken,
  verifyActivationEmailStopToken,
  type ActivationEmailTokenPayload,
} from './activation-email-token.util';
import { trackActivationEmailsChanged, type ActivationEmailsChangeVia } from './activation-emails-analytics';

/**
 * Public, unguarded: the signed token from an activation email is the only credential (LAB-3506).
 *
 * `stop` takes the token from the JSON body (the FE stop page, on load) or from the `token` query (a mail client's
 * RFC 8058 List-Unsubscribe one-click POST, form body `List-Unsubscribe=One-Click`; the route is excluded from the
 * JSON-only content-type middleware for that). Bad, expired or wrong-purpose token: 401. Unknown member: 404
 * (from the preference service). Repeating a call succeeds; PostHog hears only a change. The response `email` is the
 * member's current email only when it matches the token's `emailHash` (the address the email went to), else null.
 */
@ApiTags('Activation emails - Public')
@Controller('v1/activation-emails')
export class ActivationEmailsPublicController {
  private readonly logger = new Logger(ActivationEmailsPublicController.name);

  constructor(
    private readonly preference: ActivationEmailPreferenceService,
    private readonly analytics: AnalyticsService
  ) {}

  @Post('stop')
  @HttpCode(200)
  @NoCache()
  async stop(@Body() body: unknown, @Query('token') queryToken: unknown): Promise<ActivationEmailsLinkResponse> {
    return this.fromLink(body, queryToken, false);
  }

  @Post('resume')
  @HttpCode(200)
  @NoCache()
  async resume(@Body() body: unknown, @Query('token') queryToken: unknown): Promise<ActivationEmailsLinkResponse> {
    return this.fromLink(body, queryToken, true);
  }

  private async fromLink(body: unknown, queryToken: unknown, enabled: boolean): Promise<ActivationEmailsLinkResponse> {
    const bodyToken = typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined;
    const fromBody = typeof bodyToken === 'string' && bodyToken.trim() !== '';
    const parsed = ActivationEmailsTokenRequestSchema.safeParse({ token: fromBody ? bodyToken : queryToken });
    if (!parsed.success) {
      throw new BadRequestException('token is required');
    }
    let payload: ActivationEmailTokenPayload;
    try {
      payload = verifyActivationEmailStopToken(parsed.data.token);
    } catch (error) {
      throw new UnauthorizedException(error instanceof Error ? error.message : 'Invalid token');
    }
    const { memberUid } = payload;
    const result = await this.preference.change(memberUid, enabled);
    if (result.changed) {
      const via: ActivationEmailsChangeVia = !enabled && !fromBody ? 'list-unsubscribe' : 'link';
      trackActivationEmailsChanged(this.analytics, this.logger, { memberUid, enabled, via });
    }
    // Only the address the email went to: a token from an old mailbox must not reveal the member's new email.
    return {
      email: emailShownForToken(result.email, payload),
      activationEmailsEnabled: result.activationEmailsEnabled,
    };
  }
}
