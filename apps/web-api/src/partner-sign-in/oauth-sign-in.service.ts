import { CACHE_MANAGER, Inject, Injectable, Logger } from '@nestjs/common';
import { Cache } from 'cache-manager';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { MemberSignInService } from '../integration-keys/member-sign-in.service';
import { SignUpPartner } from '../partner-sign-up/partner-sign-up.constants';
import { OAUTH_PROVIDERS, OAuthProviderName } from './oauth-providers';
import { partnerCallback } from './partner-origins';
import { PartnerReadersService } from './partner-readers.service';
import { APP_STATE, cacheKey, OAUTH_TTL_SECONDS } from './partner-sign-in.constants';

/** A started sign-in, kept until Google or GitHub sends the reader back. */
interface PendingSignIn {
  provider: OAuthProviderName;
  partner: SignUpPartner;
  callback: string;
  appState: string;
  codeVerifier: string;
  /** The reader accepted the Terms and the Privacy Policy on the partner's page, so a new account may be created. */
  agreed: boolean;
}

/** Where the reader's window goes next, and the cookie that ties the sign-in to that window. */
export type OAuthStep =
  | { kind: 'redirect'; url: string; setNonce?: string; clearNonce?: boolean }
  | { kind: 'error'; status: number; message: string; setNonce?: undefined; clearNonce?: boolean };

const base64url = (buffer: Buffer) => buffer.toString('base64url');

/**
 * Google and GitHub sign-in for a partner app's own page (LAB-3563). The partner opens one small window on
 * `start`; LabOS sends it straight to Google or GitHub, takes it back on `callback`, finds or creates the member by the
 * address the provider vouches for, and hands the partner a one-time code on the callback it registered. The partner
 * redeems the code with its integration key, as it does for a LabOS sign-in. No Privy and no LabOS page on the way.
 */
@Injectable()
export class OAuthSignInService {
  private readonly logger = new Logger(OAuthSignInService.name);

  constructor(
    private readonly readers: PartnerReadersService,
    private readonly signIn: MemberSignInService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache
  ) {}

  /** This API's own callback for a provider: what Google and GitHub must have registered. */
  static callbackUrl(provider: OAuthProviderName): string {
    const base = (process.env.PARTNER_SIGN_IN_API_URL ?? '').trim().replace(/\/+$/, '');
    return `${base}/v1/partner-sign-in/${provider}/callback`;
  }

  async start(
    provider: OAuthProviderName,
    redirectUri: unknown,
    appState: unknown,
    agreed?: unknown
  ): Promise<OAuthStep> {
    const callback = partnerCallback(redirectUri);
    if (!callback || typeof appState !== 'string' || !APP_STATE.test(appState)) {
      return { kind: 'error', status: 400, message: 'This sign-in link is not valid.' };
    }
    if (!OAUTH_PROVIDERS[provider].enabled()) {
      return { kind: 'redirect', url: this.back(callback.url.toString(), appState, { error: 'provider_unavailable' }) };
    }

    const nonce = base64url(randomBytes(32));
    const codeVerifier = base64url(randomBytes(48));
    const pending: PendingSignIn = {
      provider,
      partner: callback.partner,
      callback: callback.url.toString(),
      appState,
      codeVerifier,
      agreed: agreed === '1' || agreed === 'true',
    };
    await this.cache.set(cacheKey('oauth', nonce), pending, { ttl: OAUTH_TTL_SECONDS });

    const url = OAUTH_PROVIDERS[provider].authorizeUrl({
      redirectUri: OAuthSignInService.callbackUrl(provider),
      state: nonce,
      codeChallenge: base64url(createHash('sha256').update(codeVerifier).digest()),
    });
    return { kind: 'redirect', url, setNonce: nonce };
  }

  async callback(
    provider: OAuthProviderName,
    query: { code?: unknown; state?: unknown; error?: unknown },
    cookieNonce: string | undefined
  ): Promise<OAuthStep> {
    const expired: OAuthStep = {
      kind: 'error',
      status: 400,
      message: 'This sign-in has expired. Close this window and try again.',
      clearNonce: true,
    };
    const state = typeof query.state === 'string' ? query.state : '';
    if (!state) return expired;

    const key = cacheKey('oauth', state);
    const pending = await this.cache.get<PendingSignIn>(key);
    if (!pending || pending.provider !== provider) return expired;
    await this.cache.del(key);
    // The window that started the sign-in must be the one that finishes it.
    if (!cookieNonce || !same(cookieNonce, state)) return expired;

    const back = (params: Record<string, string>) => ({
      kind: 'redirect' as const,
      url: this.back(pending.callback, pending.appState, params),
      clearNonce: true,
    });
    if (query.error || typeof query.code !== 'string' || !query.code) {
      return back({ error: query.error === 'access_denied' ? 'access_denied' : 'sign_in_failed' });
    }

    try {
      const profile = await OAUTH_PROVIDERS[provider].profile({
        code: query.code,
        redirectUri: OAuthSignInService.callbackUrl(provider),
        codeVerifier: pending.codeVerifier,
      });
      if (!profile.email || !profile.emailVerified) return back({ error: 'email_not_verified' });

      // A new account needs the reader's consent from the partner's page; without it the partner asks for it first.
      const existing = await this.readers.findMember(profile.email);
      if (!existing && !pending.agreed) return back({ error: 'sign_up_required' });
      if (!existing) {
        await this.readers.findOrCreateMember({ partner: pending.partner, email: profile.email, name: profile.name });
      }
      const { code } = await this.signIn.issueCode(profile.email);
      return back({ code });
    } catch (error: any) {
      this.logger.error(`${provider} sign-in failed`, error?.response?.data ?? error?.message);
      return back({ error: 'sign_in_failed' });
    }
  }

  private back(callback: string, appState: string, params: Record<string, string>): string {
    const url = new URL(callback);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    url.searchParams.set('state', appState);
    return url.toString();
  }
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
