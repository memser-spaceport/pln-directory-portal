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
import { verifyActivationEmailStopToken } from './activation-email-token.util';
import { trackActivationEmailsChanged, type ActivationEmailsChangeVia } from './activation-emails-analytics';

/**
 * Public, unguarded: the signed token from an activation email is the only credential (LAB-3506).
 *
 * `stop` takes the token from the JSON body (the FE stop page, on load) or from the `token` query (a mail client's
 * RFC 8058 List-Unsubscribe one-click POST, form body `List-Unsubscribe=One-Click`; the route is excluded from the
 * JSON-only content-type middleware for that). Bad, expired or wrong-purpose token: 401. Unknown member: 404
 * (from the preference service). Repeating a call succeeds; PostHog hears only a change.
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
    let memberUid: string;
    try {
      memberUid = verifyActivationEmailStopToken(parsed.data.token).memberUid;
    } catch (error) {
      throw new UnauthorizedException(error instanceof Error ? error.message : 'Invalid token');
    }
    const result = await this.preference.change(memberUid, enabled);
    if (result.changed) {
      const via: ActivationEmailsChangeVia = !enabled && !fromBody ? 'list-unsubscribe' : 'link';
      trackActivationEmailsChanged(this.analytics, this.logger, { memberUid, enabled, via });
    }
    return { email: result.email, activationEmailsEnabled: result.activationEmailsEnabled };
  }
}
