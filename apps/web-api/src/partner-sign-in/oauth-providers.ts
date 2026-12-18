import axios from 'axios';

export type OAuthProviderName = 'google' | 'github';

/** What LabOS keeps from a Google or GitHub account: the address the provider vouches for, and a name. */
export interface OAuthProfile {
  email: string;
  emailVerified: boolean;
  name: string;
}

export interface OAuthProvider {
  /** Configured on this environment (a client id and secret are set). */
  enabled(): boolean;
  authorizeUrl(input: { redirectUri: string; state: string; codeChallenge: string }): string;
  profile(input: { code: string; redirectUri: string; codeVerifier: string }): Promise<OAuthProfile>;
}

const env = (name: string) => (process.env[name] ?? '').trim();

/** Google, with only `openid email profile`: no Google review is needed for these. PKCE as well as the secret. */
export const google: OAuthProvider = {
  enabled: () => !!env('PARTNER_GOOGLE_CLIENT_ID') && !!env('PARTNER_GOOGLE_CLIENT_SECRET'),
  authorizeUrl: ({ redirectUri, state, codeChallenge }) =>
    `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: env('PARTNER_GOOGLE_CLIENT_ID'),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    })}`,
  profile: async ({ code, redirectUri, codeVerifier }) => {
    const { data: token } = await axios.post(
      'https://oauth2.googleapis.com/token',
      new URLSearchParams({
        code,
        client_id: env('PARTNER_GOOGLE_CLIENT_ID'),
        client_secret: env('PARTNER_GOOGLE_CLIENT_SECRET'),
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );
    const { data: user } = await axios.get('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    return {
      email: String(user.email ?? '').toLowerCase(),
      emailVerified: user.email_verified === true,
      name: String(user.name ?? ''),
    };
  },
};

/** GitHub: the primary verified address from `/user/emails`, since the profile email may be hidden or unverified. */
export const github: OAuthProvider = {
  enabled: () => !!env('PARTNER_GITHUB_CLIENT_ID') && !!env('PARTNER_GITHUB_CLIENT_SECRET'),
  authorizeUrl: ({ redirectUri, state }) =>
    `https://github.com/login/oauth/authorize?${new URLSearchParams({
      client_id: env('PARTNER_GITHUB_CLIENT_ID'),
      redirect_uri: redirectUri,
      scope: 'read:user user:email',
      state,
    })}`,
  profile: async ({ code, redirectUri }) => {
    const { data: token } = await axios.post(
      'https://github.com/login/oauth/access_token',
      {
        client_id: env('PARTNER_GITHUB_CLIENT_ID'),
        client_secret: env('PARTNER_GITHUB_CLIENT_SECRET'),
        code,
        redirect_uri: redirectUri,
      },
      { headers: { Accept: 'application/json' } }
    );
    if (!token?.access_token) throw new Error(`GitHub token exchange failed: ${token?.error ?? 'no token'}`);
    const headers = {
      Authorization: `Bearer ${token.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'LabOS',
    };
    const [{ data: user }, { data: emails }] = await Promise.all([
      axios.get('https://api.github.com/user', { headers }),
      axios.get('https://api.github.com/user/emails', { headers }),
    ]);
    const list: { email: string; primary: boolean; verified: boolean }[] = Array.isArray(emails) ? emails : [];
    const chosen = list.find((item) => item.primary && item.verified) ?? list.find((item) => item.verified);
    return {
      email: String(chosen?.email ?? '').toLowerCase(),
      emailVerified: !!chosen,
      name: String(user?.name || user?.login || ''),
    };
  },
};

export const OAUTH_PROVIDERS: Record<OAuthProviderName, OAuthProvider> = { google, github };

export const isOAuthProvider = (value: string): value is OAuthProviderName =>
  Object.prototype.hasOwnProperty.call(OAUTH_PROVIDERS, value);
