import { createHmac } from 'crypto';
import {
  ACTIVATION_EMAILS_STOP_PURPOSE,
  ACTIVATION_EMAIL_TOKEN_MAX_AGE_SECONDS,
  hasActivationEmailTokenSecret,
  issueActivationEmailStopToken,
  verifyActivationEmailStopToken,
} from './activation-email-token.util';

const DAY_SECONDS = 24 * 60 * 60;

function forge(payload: object, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(`v1.${body}`).digest('base64url');
  return `v1.${body}.${sig}`;
}

describe('activation email stop token (LAB-3506)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'activation-secret';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('round-trips the member uid with the stop purpose', () => {
    const payload = verifyActivationEmailStopToken(issueActivationEmailStopToken('member-1'));
    expect(payload).toEqual(
      expect.objectContaining({ purpose: ACTIVATION_EMAILS_STOP_PURPOSE, memberUid: 'member-1' })
    );
  });

  it('is valid for 365 days and expired after', () => {
    expect(ACTIVATION_EMAIL_TOKEN_MAX_AGE_SECONDS).toBe(365 * DAY_SECONDS);
    const now = Date.now();
    const at364 = issueActivationEmailStopToken('member-1', now - 364 * DAY_SECONDS * 1000);
    expect(verifyActivationEmailStopToken(at364).memberUid).toBe('member-1');
    const at366 = issueActivationEmailStopToken('member-1', now - 366 * DAY_SECONDS * 1000);
    expect(() => verifyActivationEmailStopToken(at366)).toThrow('Token expired');
  });

  it('rejects a token signed with another secret (e.g. a suggested-candidates token)', () => {
    const other = forge(
      { purpose: ACTIVATION_EMAILS_STOP_PURPOSE, memberUid: 'member-1', iat: Math.floor(Date.now() / 1000) },
      'suggested-candidates-secret'
    );
    expect(() => verifyActivationEmailStopToken(other)).toThrow('Invalid token signature');
  });

  it('rejects a wrong purpose even with the right secret', () => {
    const wrong = forge(
      { purpose: 'suggested-candidates-unsubscribe', memberUid: 'member-1', iat: Math.floor(Date.now() / 1000) },
      'activation-secret'
    );
    expect(() => verifyActivationEmailStopToken(wrong)).toThrow('Wrong token purpose');
  });

  it('rejects malformed and tampered tokens', () => {
    expect(() => verifyActivationEmailStopToken('nope')).toThrow('Malformed token');
    const token = issueActivationEmailStopToken('member-1');
    const [v, body, sig] = token.split('.');
    expect(() => verifyActivationEmailStopToken(`v2.${body}.${sig}`)).toThrow('Unsupported token version');
    expect(() => verifyActivationEmailStopToken(`${v}.${body}x.${sig}`)).toThrow('Invalid token signature');
  });

  it('reports a missing secret', () => {
    delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
    expect(hasActivationEmailTokenSecret()).toBe(false);
    expect(() => issueActivationEmailStopToken('member-1')).toThrow('ACTIVATION_EMAIL_TOKEN_SECRET');
  });
});
