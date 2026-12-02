import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { ActivationEmailPreferenceService } from './activation-email-preference.service';
import { issueActivationEmailStopToken } from './activation-email-token.util';
import { ActivationEmailsPublicController } from './activation-emails-public.controller';

/** The member's whole NotificationSetting row, so a test can see that stopping touches nothing else. */
type Row = {
  memberUid: string;
  activationEmailsEnabled: boolean;
  suggestedCandidatesEmailEnabled: boolean;
  subscribed: boolean;
};

function setup(rows: Row[] = []) {
  const settings = new Map(rows.map((row) => [row.memberUid, { ...row }]));
  const members = new Map([
    ['m1', { uid: 'm1', email: 'ada@example.com' }],
    ['m2', { uid: 'm2', email: null }],
  ]);
  const prisma = {
    member: { findUnique: jest.fn(async ({ where }) => members.get(where.uid) ?? null) },
    notificationSetting: {
      findUnique: jest.fn(async ({ where }) => settings.get(where.memberUid) ?? null),
      upsert: jest.fn(async ({ where, update, create }) => {
        const existing = settings.get(where.memberUid);
        const next = existing
          ? { ...existing, ...update }
          : { suggestedCandidatesEmailEnabled: true, subscribed: false, activationEmailsEnabled: true, ...create };
        settings.set(where.memberUid, next);
        return next;
      }),
    },
  };
  const analytics = { trackEvent: jest.fn().mockResolvedValue(undefined) };
  const preference = new ActivationEmailPreferenceService(prisma as never);
  const controller = new ActivationEmailsPublicController(preference, analytics as never);
  return { controller, preference, prisma, settings, analytics };
}

describe('POST v1/activation-emails/stop and /resume (LAB-3506)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'activation-secret';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('one click stops them: activation emails off, the email returned, other settings unchanged', async () => {
    const { controller, settings, prisma, analytics } = setup([
      { memberUid: 'm1', activationEmailsEnabled: true, suggestedCandidatesEmailEnabled: true, subscribed: true },
    ]);
    const token = issueActivationEmailStopToken('m1', 'ada@example.com');

    await expect(controller.stop({ token }, undefined)).resolves.toEqual({
      email: 'ada@example.com',
      activationEmailsEnabled: false,
    });

    expect(settings.get('m1')).toEqual({
      memberUid: 'm1',
      activationEmailsEnabled: false,
      suggestedCandidatesEmailEnabled: true,
      subscribed: true,
    });
    expect(prisma.notificationSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { activationEmailsEnabled: false } })
    );
    expect(analytics.trackEvent).toHaveBeenCalledWith({
      name: 'activation-emails-stopped',
      distinctId: 'm1',
      properties: { via: 'link' },
    });
  });

  it('stops a member without a setting row (absent row counts as on)', async () => {
    const { controller, settings, analytics } = setup();
    await expect(
      controller.stop({ token: issueActivationEmailStopToken('m1', 'ada@example.com') }, undefined)
    ).resolves.toEqual({
      email: 'ada@example.com',
      activationEmailsEnabled: false,
    });
    expect(settings.get('m1')?.activationEmailsEnabled).toBe(false);
    expect(analytics.trackEvent).toHaveBeenCalledTimes(1);
  });

  it('Gmail one-click: the token in the query with a List-Unsubscribe=One-Click form body', async () => {
    const { controller, settings, analytics } = setup();
    const token = issueActivationEmailStopToken('m1', 'ada@example.com');
    await expect(controller.stop({ 'List-Unsubscribe': 'One-Click' }, token)).resolves.toEqual({
      email: 'ada@example.com',
      activationEmailsEnabled: false,
    });
    expect(settings.get('m1')?.activationEmailsEnabled).toBe(false);
    expect(analytics.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'activation-emails-stopped', properties: { via: 'list-unsubscribe' } })
    );
  });

  it('a multipart one-click POST leaves no parsed body; the query token still works', async () => {
    const { controller } = setup();
    await expect(controller.stop(undefined, issueActivationEmailStopToken('m1', 'ada@example.com'))).resolves.toEqual(
      expect.objectContaining({ activationEmailsEnabled: false })
    );
  });

  it('repeating stop succeeds and is tracked once', async () => {
    const { controller, analytics } = setup();
    const token = issueActivationEmailStopToken('m1', 'ada@example.com');
    await controller.stop({ token }, undefined);
    await expect(controller.stop({ token }, undefined)).resolves.toEqual({
      email: 'ada@example.com',
      activationEmailsEnabled: false,
    });
    expect(analytics.trackEvent).toHaveBeenCalledTimes(1);
  });

  it('turns them back on with the same token', async () => {
    const { controller, settings, analytics } = setup([
      { memberUid: 'm1', activationEmailsEnabled: false, suggestedCandidatesEmailEnabled: false, subscribed: true },
    ]);
    const token = issueActivationEmailStopToken('m1', 'ada@example.com');
    await expect(controller.resume({ token }, undefined)).resolves.toEqual({
      email: 'ada@example.com',
      activationEmailsEnabled: true,
    });
    expect(settings.get('m1')).toEqual(
      expect.objectContaining({ activationEmailsEnabled: true, suggestedCandidatesEmailEnabled: false })
    );
    expect(analytics.trackEvent).toHaveBeenCalledWith({
      name: 'activation-emails-resumed',
      distinctId: 'm1',
      properties: { via: 'link' },
    });
    // Repeating resume succeeds without a second event.
    await expect(controller.resume({ token }, undefined)).resolves.toEqual(
      expect.objectContaining({ activationEmailsEnabled: true })
    );
    expect(analytics.trackEvent).toHaveBeenCalledTimes(1);
  });

  it('a token from an old mailbox does not reveal the member’s current email', async () => {
    const { controller, settings } = setup();
    const token = issueActivationEmailStopToken('m1', 'ada@old-employer.example');
    await expect(controller.stop({ token }, undefined)).resolves.toEqual({
      email: null,
      activationEmailsEnabled: false,
    });
    expect(settings.get('m1')?.activationEmailsEnabled).toBe(false);
    await expect(controller.resume({ token }, undefined)).resolves.toEqual({
      email: null,
      activationEmailsEnabled: true,
    });
  });

  it('a token without an email hash gets a null email', async () => {
    const { controller } = setup();
    await expect(controller.stop({ token: issueActivationEmailStopToken('m1', null) }, undefined)).resolves.toEqual({
      email: null,
      activationEmailsEnabled: false,
    });
  });

  it('returns a null email for a member without one', async () => {
    const { controller } = setup();
    await expect(
      controller.stop({ token: issueActivationEmailStopToken('m2', 'old@example.com') }, undefined)
    ).resolves.toEqual({
      email: null,
      activationEmailsEnabled: false,
    });
  });

  it('answers 400 without a token', async () => {
    const { controller } = setup();
    await expect(controller.stop({}, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.resume({ token: '  ' }, undefined)).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['a malformed token', () => 'not-a-token'],
    [
      'an expired token',
      () => issueActivationEmailStopToken('m1', 'ada@example.com', Date.now() - 366 * 24 * 60 * 60 * 1000),
    ],
    [
      'a wrong-purpose token',
      () => {
        const body = Buffer.from(
          JSON.stringify({
            purpose: 'suggested-candidates-unsubscribe',
            memberUid: 'm1',
            iat: Math.floor(Date.now() / 1000),
          })
        ).toString('base64url');
        const sig = createHmac('sha256', 'activation-secret').update(`v1.${body}`).digest('base64url');
        return `v1.${body}.${sig}`;
      },
    ],
  ])('answers 401 for %s and changes nothing', async (_label, makeToken) => {
    const { controller, prisma } = setup();
    await expect(controller.stop({ token: makeToken() }, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.resume({ token: makeToken() }, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown member', async () => {
    const { controller, prisma } = setup();
    await expect(
      controller.stop({ token: issueActivationEmailStopToken('ghost', 'ada@example.com') }, undefined)
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });

  it('never fails the route when PostHog throws', async () => {
    const { controller, analytics } = setup();
    analytics.trackEvent.mockImplementation(() => {
      throw new Error('posthog down');
    });
    await expect(
      controller.stop({ token: issueActivationEmailStopToken('m1', 'ada@example.com') }, undefined)
    ).resolves.toEqual(expect.objectContaining({ activationEmailsEnabled: false }));
  });
});

describe('ActivationEmailPreferenceService (LAB-3506)', () => {
  it('reads an absent row as on and never creates a row on read', async () => {
    const { preference, prisma } = setup();
    await expect(preference.isEnabled('m1')).resolves.toBe(true);
    await expect(preference.get('m1')).resolves.toEqual({ memberUid: 'm1', activationEmailsEnabled: true });
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });

  it('404s get for an unknown member', async () => {
    const { preference } = setup();
    await expect(preference.get('ghost')).rejects.toBeInstanceOf(NotFoundException);
  });
});
