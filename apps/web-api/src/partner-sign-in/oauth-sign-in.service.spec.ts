jest.mock('../partner-sign-up/partner-sign-up.service', () => ({ PartnerSignUpService: class {} }));
jest.mock('../integration-keys/member-sign-in.service', () => ({ MemberSignInService: class {} }));

import { OAUTH_PROVIDERS } from './oauth-providers';
import { OAuthSignInService } from './oauth-sign-in.service';
import type { PartnerReadersService } from './partner-readers.service';
import type { MemberSignInService } from '../integration-keys/member-sign-in.service';

class MemoryCache {
  store = new Map<string, unknown>();
  get = jest.fn(async (key: string) => this.store.get(key));
  set = jest.fn(async (key: string, value: unknown) => {
    this.store.set(key, value);
  });
  del = jest.fn(async (key: string) => {
    this.store.delete(key);
  });
}

const CALLBACK = 'https://www.plneuro.xyz/neuro-atlas/api/labos/callback';
const APP_STATE = 'appState_1234567890abcdef';

describe('OAuthSignInService', () => {
  let cache: MemoryCache;
  let readers: { findMember: jest.Mock; findOrCreateMember: jest.Mock };
  let signIn: { issueCode: jest.Mock };
  let service: OAuthSignInService;
  const env = { ...process.env };

  beforeEach(() => {
    process.env.SIGN_IN_PARTNER_ORIGINS = 'neuro-atlas=https://www.plneuro.xyz';
    process.env.PARTNER_SIGN_IN_API_URL = 'https://dev-directory.os.pl.xyz';
    process.env.PARTNER_GOOGLE_CLIENT_ID = 'google-client';
    process.env.PARTNER_GOOGLE_CLIENT_SECRET = 'google-secret';
    cache = new MemoryCache();
    readers = {
      findMember: jest.fn().mockResolvedValue('member-1'),
      findOrCreateMember: jest.fn().mockResolvedValue('member-1'),
    };
    signIn = { issueCode: jest.fn().mockResolvedValue({ code: 'one-time-code' }) };
    service = new OAuthSignInService(
      readers as unknown as PartnerReadersService,
      signIn as unknown as MemberSignInService,
      cache as never
    );
  });

  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  async function started() {
    const step = await service.start('google', CALLBACK, APP_STATE);
    if (step.kind !== 'redirect' || !step.setNonce) throw new Error('not started');
    return { step, nonce: step.setNonce };
  }

  describe('start', () => {
    it('sends the window straight to Google with our callback and a fresh state', async () => {
      const { step, nonce } = await started();
      const url = new URL(step.url);

      expect(url.origin).toBe('https://accounts.google.com');
      expect(url.searchParams.get('client_id')).toBe('google-client');
      expect(url.searchParams.get('redirect_uri')).toBe(
        'https://dev-directory.os.pl.xyz/v1/partner-sign-in/google/callback'
      );
      expect(url.searchParams.get('scope')).toBe('openid email profile');
      expect(url.searchParams.get('state')).toBe(nonce);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      // The partner's own state stays with LabOS; Google never sees it.
      expect(step.url).not.toContain(APP_STATE);
    });

    it.each([
      ['a callback on another site', 'https://evil.example/callback', APP_STATE],
      ['no callback', undefined, APP_STATE],
      ['a short state', CALLBACK, 'short'],
    ])('refuses %s', async (_case, redirectUri, state) => {
      expect(await service.start('google', redirectUri, state)).toMatchObject({ kind: 'error', status: 400 });
      expect(cache.set).not.toHaveBeenCalled();
    });

    it('sends the reader back to the partner when the provider is not configured here', async () => {
      delete process.env.PARTNER_GOOGLE_CLIENT_SECRET;
      const step = await service.start('google', CALLBACK, APP_STATE);
      expect(step).toMatchObject({ kind: 'redirect' });
      const url = new URL((step as { url: string }).url);
      expect(url.searchParams.get('error')).toBe('provider_unavailable');
      expect(url.searchParams.get('state')).toBe(APP_STATE);
    });
  });

  describe('callback', () => {
    beforeEach(() => {
      jest
        .spyOn(OAUTH_PROVIDERS.google, 'profile')
        .mockResolvedValue({ email: 'ada@example.com', emailVerified: true, name: 'Ada' });
    });

    it('signs an existing member in and gives the partner a one-time code', async () => {
      const { nonce } = await started();
      const step = await service.callback('google', { code: 'google-code', state: nonce }, nonce);

      expect(readers.findMember).toHaveBeenCalledWith('ada@example.com');
      expect(readers.findOrCreateMember).not.toHaveBeenCalled();
      expect(signIn.issueCode).toHaveBeenCalledWith('ada@example.com');
      expect(step).toMatchObject({ kind: 'redirect', clearNonce: true });
      const url = new URL((step as { url: string }).url);
      expect(`${url.origin}${url.pathname}`).toBe(CALLBACK);
      expect(url.searchParams.get('code')).toBe('one-time-code');
      expect(url.searchParams.get('state')).toBe(APP_STATE);
    });

    it('creates a new reader only when they accepted the Terms on the partner page', async () => {
      readers.findMember.mockResolvedValue(null);
      const refused = await started();
      const step = await service.callback('google', { code: 'c', state: refused.nonce }, refused.nonce);
      expect(new URL((step as { url: string }).url).searchParams.get('error')).toBe('sign_up_required');
      expect(readers.findOrCreateMember).not.toHaveBeenCalled();
      expect(signIn.issueCode).not.toHaveBeenCalled();

      const agreed = await service.start('google', CALLBACK, APP_STATE, '1');
      const nonce = (agreed as { setNonce: string }).setNonce;
      const created = await service.callback('google', { code: 'c', state: nonce }, nonce);
      expect(readers.findOrCreateMember).toHaveBeenCalledWith({
        partner: 'neuro-atlas',
        email: 'ada@example.com',
        name: 'Ada',
      });
      expect(new URL((created as { url: string }).url).searchParams.get('code')).toBe('one-time-code');
    });

    it('works once per started sign-in', async () => {
      const { nonce } = await started();
      await service.callback('google', { code: 'google-code', state: nonce }, nonce);
      expect(await service.callback('google', { code: 'google-code', state: nonce }, nonce)).toMatchObject({
        kind: 'error',
      });
    });

    it('refuses a window that did not start the sign-in', async () => {
      const { nonce } = await started();
      expect(await service.callback('google', { code: 'c', state: nonce }, 'another-cookie')).toMatchObject({
        kind: 'error',
      });
      expect(await service.callback('google', { code: 'c', state: 'unknown' }, 'unknown')).toMatchObject({
        kind: 'error',
      });
      expect(readers.findMember).not.toHaveBeenCalled();
    });

    it('refuses an address the provider has not verified', async () => {
      jest
        .spyOn(OAUTH_PROVIDERS.google, 'profile')
        .mockResolvedValue({ email: 'ada@example.com', emailVerified: false, name: 'Ada' });
      const { nonce } = await started();
      const step = await service.callback('google', { code: 'c', state: nonce }, nonce);
      expect(new URL((step as { url: string }).url).searchParams.get('error')).toBe('email_not_verified');
      expect(readers.findOrCreateMember).not.toHaveBeenCalled();
    });

    it('tells the partner when the reader cancels', async () => {
      const { nonce } = await started();
      const step = await service.callback('google', { error: 'access_denied', state: nonce }, nonce);
      expect(new URL((step as { url: string }).url).searchParams.get('error')).toBe('access_denied');
    });
  });
});
