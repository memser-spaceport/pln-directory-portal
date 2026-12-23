import { createHash, createHmac, timingSafeEqual } from 'crypto';

/**
 * Signed token for the "Stop these emails" link and the List-Unsubscribe URL of every activation email (LAB-3506).
 *
 * Same `v1.<base64url json>.<base64url hmac>` format as `suggested-candidates-token.util.ts`, deliberately not
 * shared with it: its own secret (`ACTIVATION_EMAIL_TOKEN_SECRET`) means a token of another email fails the
 * signature check here, and the `purpose` field rejects any later token of the same format.
 *
 * `emailHash` is a short hash of the address the email went to (never the address: the token sits in a URL). The
 * public stop/resume response shows the member's current email only when it still hashes to it, so a token from an
 * old mailbox (an ex-employer's, after the member changed email) does not reveal the new address.
 */
export const ACTIVATION_EMAILS_STOP_PURPOSE = 'activation-emails-stop';
/**
 * The calendar emails' stop links (LAB-3751): the same format and secret, its own purpose, so a token of one kind is
 * refused by the other's routes. Its `scope` says what it stops: every calendar email, or one calendar's.
 */
export const CALENDAR_EMAILS_STOP_PURPOSE = 'calendar-emails-stop';
export type EmailStopPurpose = typeof ACTIVATION_EMAILS_STOP_PURPOSE | typeof CALENDAR_EMAILS_STOP_PURPOSE;

/** `all`, or one calendar: a followed focus area, city or shared calendar, or the member's own (`EVENT_CALENDAR`). */
export type CalendarEmailStopScope = 'all' | { kind: 'FOCUS_AREA' | 'CITY' | 'EVENT_CALENDAR'; value: string };

export type CalendarEmailTokenPayload = ActivationEmailTokenPayload<typeof CALENDAR_EMAILS_STOP_PURPOSE> & {
  scope: CalendarEmailStopScope;
};

const CALENDAR_KINDS = ['FOCUS_AREA', 'CITY', 'EVENT_CALENDAR'];

/** 365 days: a stop link in an old email must still work. */
export const ACTIVATION_EMAIL_TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export interface ActivationEmailTokenPayload<P extends EmailStopPurpose = typeof ACTIVATION_EMAILS_STOP_PURPOSE> {
  purpose: P;
  memberUid: string;
  /** `activationEmailHash` of the recipient address; absent in a token issued without one. */
  emailHash?: string;
  iat: number;
}

const VERSION = 'v1';

export const hasActivationEmailTokenSecret = (): boolean => Boolean(process.env.ACTIVATION_EMAIL_TOKEN_SECRET);

const getSecret = (): string => {
  const secret = process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
  if (!secret) {
    throw new Error('ACTIVATION_EMAIL_TOKEN_SECRET environment variable is not set');
  }
  return secret;
};

const base64UrlEncode = (input: Buffer | string): string => {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const base64UrlDecode = (input: string): Buffer => {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
};

const sign = (data: string): string => base64UrlEncode(createHmac('sha256', getSecret()).update(data).digest());

/** First 16 hex characters of sha256 of the trimmed, lower-cased email. */
export const activationEmailHash = (email: string): string =>
  createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 16);

/**
 * The member's current email for the stop/resume response: only when it hashes to the token's `emailHash` (the
 * address the email went to), else null. A token without `emailHash` gets null.
 */
export const emailShownForToken = (
  currentEmail: string | null | undefined,
  payload: Pick<ActivationEmailTokenPayload, 'emailHash'>
): string | null => {
  if (!currentEmail || !payload.emailHash) return null;
  const a = new TextEncoder().encode(activationEmailHash(currentEmail));
  const b = new TextEncoder().encode(payload.emailHash);
  return a.length === b.length && timingSafeEqual(a, b) ? currentEmail : null;
};

export const issueActivationEmailStopToken = (
  memberUid: string,
  recipientEmail: string | null,
  now = Date.now()
): string => issueEmailStopToken(ACTIVATION_EMAILS_STOP_PURPOSE, memberUid, recipientEmail, now);

/** A stop token of the calendar emails (LAB-3751), for every calendar email or for one calendar's. */
export const issueCalendarEmailStopToken = (
  memberUid: string,
  recipientEmail: string | null,
  scope: CalendarEmailStopScope,
  now = Date.now()
): string =>
  issueEmailStopToken(CALENDAR_EMAILS_STOP_PURPOSE, memberUid, recipientEmail, now, {
    scope: scope === 'all' ? 'all' : { kind: scope.kind, value: scope.value },
  });

const issueEmailStopToken = (
  purpose: EmailStopPurpose,
  memberUid: string,
  recipientEmail: string | null,
  now: number,
  extra: { scope?: CalendarEmailStopScope } = {}
): string => {
  const payload: ActivationEmailTokenPayload<EmailStopPurpose> & { scope?: CalendarEmailStopScope } = {
    purpose,
    memberUid,
    ...(recipientEmail ? { emailHash: activationEmailHash(recipientEmail) } : {}),
    iat: Math.floor(now / 1000),
    ...extra,
  };
  const body = base64UrlEncode(JSON.stringify(payload));
  return `${VERSION}.${body}.${sign(`${VERSION}.${body}`)}`;
};

/** Returns the payload, or throws an Error whose message says why the token is not acceptable. */
export const verifyActivationEmailStopToken = (
  token: string,
  maxAgeSeconds = ACTIVATION_EMAIL_TOKEN_MAX_AGE_SECONDS
): ActivationEmailTokenPayload => verifyEmailStopToken(token, ACTIVATION_EMAILS_STOP_PURPOSE, maxAgeSeconds);

/** A calendar emails' token (LAB-3751); an activation token is refused as the wrong purpose, a bad scope as malformed. */
export const verifyCalendarEmailStopToken = (
  token: string,
  maxAgeSeconds = ACTIVATION_EMAIL_TOKEN_MAX_AGE_SECONDS
): CalendarEmailTokenPayload => {
  const payload = verifyEmailStopToken(
    token,
    CALENDAR_EMAILS_STOP_PURPOSE,
    maxAgeSeconds
  ) as Partial<CalendarEmailTokenPayload>;
  const scope = payload.scope;
  const valid =
    scope === 'all' ||
    (!!scope &&
      typeof scope === 'object' &&
      CALENDAR_KINDS.includes(scope.kind) &&
      typeof scope.value === 'string' &&
      scope.value.length > 0);
  if (!valid) throw new Error('Malformed token');
  return payload as CalendarEmailTokenPayload;
};

const verifyEmailStopToken = <P extends EmailStopPurpose>(
  token: string,
  purpose: P,
  maxAgeSeconds: number
): ActivationEmailTokenPayload<P> => {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const [version, body, providedSig] = parts;
  if (version !== VERSION) throw new Error('Unsupported token version');

  const expectedSig = sign(`${version}.${body}`);
  // Plain Uint8Arrays: TypeScript 5.6 types no longer accept a Buffer where `timingSafeEqual` wants an ArrayBufferView.
  const a = new TextEncoder().encode(providedSig);
  const b = new TextEncoder().encode(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error('Invalid token signature');
  }

  let decoded: Partial<ActivationEmailTokenPayload<EmailStopPurpose>>;
  try {
    decoded = JSON.parse(base64UrlDecode(body).toString('utf-8'));
  } catch {
    throw new Error('Malformed token');
  }
  if (decoded?.purpose !== purpose) throw new Error('Wrong token purpose');
  if (typeof decoded.memberUid !== 'string' || !decoded.memberUid || typeof decoded.iat !== 'number') {
    throw new Error('Malformed token');
  }
  if (decoded.emailHash !== undefined && typeof decoded.emailHash !== 'string') throw new Error('Malformed token');

  const ageSeconds = Math.floor(Date.now() / 1000) - decoded.iat;
  if (ageSeconds > maxAgeSeconds) throw new Error('Token expired');

  return decoded as ActivationEmailTokenPayload<P>;
};
