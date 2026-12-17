import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { parse as parseCookies, serialize as serializeCookie } from 'cookie';
import type { Request, Response } from 'express';
import { ZodSchema } from 'zod';
import { NoCache } from '../decorators/no-cache.decorator';
import { RequireIntegrationScopes } from '../decorators/require-integration-scopes.decorator';
import { IntegrationKeyGuard } from '../guards/integration-key.guard';
import { EmailSignInService } from './email-sign-in.service';
import { isOAuthProvider } from './oauth-providers';
import { OAuthSignInService, OAuthStep } from './oauth-sign-in.service';
import {
  CompleteSignUpSchema,
  OAUTH_TTL_SECONDS,
  SendEmailCodeSchema,
  VerifyEmailCodeSchema,
} from './partner-sign-in.constants';

const NONCE_COOKIE = 'labos_partner_sign_in';
const COOKIE_PATH = '/v1/partner-sign-in';

function parseBody<T>(schema: ZodSchema<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new UnprocessableEntityException(parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  return parsed.data;
}

/**
 * Google and GitHub sign-in for a partner app's page (LAB-3563). A browser window opens these, so they are public;
 * the partner's callback has to be on `SIGN_IN_PARTNER_ORIGINS` and the window carries a cookie from start to finish.
 */
@ApiExcludeController()
@Controller('v1/partner-sign-in')
@NoCache()
export class PartnerOAuthController {
  constructor(private readonly oauth: OAuthSignInService) {}

  @Get(':provider/start')
  async start(
    @Param('provider') provider: string,
    @Query('redirect_uri') redirectUri: unknown,
    @Query('state') state: unknown,
    @Query('agreed') agreed: unknown,
    @Res() res: Response
  ) {
    if (!isOAuthProvider(provider)) throw new NotFoundException();
    this.send(res, await this.oauth.start(provider, redirectUri, state, agreed));
  }

  @Get(':provider/callback')
  async callback(
    @Param('provider') provider: string,
    @Query() query: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response
  ) {
    if (!isOAuthProvider(provider)) throw new NotFoundException();
    const nonce = parseCookies(req.headers.cookie ?? '')[NONCE_COOKIE];
    this.send(res, await this.oauth.callback(provider, query, nonce));
  }

  private send(res: Response, step: OAuthStep) {
    const secure = (process.env.PARTNER_SIGN_IN_API_URL ?? '').startsWith('https://');
    const cookie = (value: string, maxAge: number) =>
      serializeCookie(NONCE_COOKIE, value, { httpOnly: true, secure, sameSite: 'lax', path: COOKIE_PATH, maxAge });
    if (step.setNonce) res.setHeader('Set-Cookie', cookie(step.setNonce, OAUTH_TTL_SECONDS));
    else if (step.clearNonce) res.setHeader('Set-Cookie', cookie('', 0));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (step.kind === 'redirect') {
      res.redirect(302, step.url);
      return;
    }
    res.status(step.status).type('text/plain').send(step.message);
  }
}

/**
 * Email-code sign-in for a partner app's own form (LAB-3563), called by the partner's server with its integration
 * key. Limited per address and per code in `EmailSignInService`, so exempt from the per-IP member limiter like the
 * other integration routes.
 */
@ApiExcludeController()
@Controller('v1/integrations/sign-in/email')
@UseGuards(IntegrationKeyGuard)
@SkipThrottle()
@NoCache()
export class PartnerEmailSignInController {
  constructor(private readonly email: EmailSignInService) {}

  @Post('send')
  @HttpCode(HttpStatus.OK)
  @RequireIntegrationScopes('members:sign-in')
  async send(@Body() body: unknown) {
    return this.email.sendCode(parseBody(SendEmailCodeSchema, body).email);
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @RequireIntegrationScopes('members:sign-in')
  async verify(@Body() body: unknown) {
    return this.email.verifyCode(parseBody(VerifyEmailCodeSchema, body));
  }

  @Post('sign-up')
  @HttpCode(HttpStatus.OK)
  @RequireIntegrationScopes('members:sign-in')
  async signUp(@Body() body: unknown) {
    return this.email.completeSignUp(parseBody(CompleteSignUpSchema, body));
  }
}
