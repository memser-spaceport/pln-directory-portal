jest.mock('fs', () => ({ ...jest.requireActual('fs'), writeFileSync: jest.fn() }));

import { ActivationEmailService, type ActivationEmailInput } from './activation-email.service';
import { activationEmailHash, verifyActivationEmailStopToken } from './activation-email-token.util';

const DAY = 24 * 60 * 60 * 1000;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NOW = new Date('2026-12-02T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

/** A member plus their `MemberActivity` timestamps (no activity row when both are null). */
type FakeMember = {
  email: string | null;
  hasInactiveEmail: boolean;
  deletedAt: Date | null;
  lastSeenAt: Date | null;
  profileUpdatedAt: Date | null;
  notificationSetting: { activationEmailsEnabled: boolean } | null;
};
type FakeSend = { uid: string; memberUid: string; kind: string; teamUid: string | null; sentAt: Date };

/**
 * In-memory Prisma: enough of member (with its `activity` relation), teamActivity and activationEmailSend for the send, and `$transaction` with a real
 * per-key lock behind `pg_advisory_xact_lock`, so overlapping sends interleave like two pods would.
 */
function fakePrisma() {
  const members = new Map<string, FakeMember>();
  const teams = new Map<string, { profileUpdatedAt: Date | null }>();
  const sends: FakeSend[] = [];
  const locks = new Map<string, Promise<void>>();
  let seq = 0;
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  const activationEmailSend = {
    findFirst: jest.fn(async ({ where }) => {
      await tick();
      return (
        sends.find(
          (send) =>
            send.memberUid === where.memberUid &&
            send.sentAt > where.sentAt.gt &&
            (where.kind === undefined || send.kind === where.kind) &&
            (where.teamUid === undefined || send.teamUid === where.teamUid)
        ) ?? null
      );
    }),
    create: jest.fn(async ({ data }) => {
      await tick();
      const row = { uid: `send-${++seq}`, ...data };
      sends.push(row);
      return { uid: row.uid };
    }),
    deleteMany: jest.fn(async ({ where }) => {
      const index = sends.findIndex((send) => send.uid === where.uid);
      if (index >= 0) sends.splice(index, 1);
      return { count: index >= 0 ? 1 : 0 };
    }),
  };
  const prisma = {
    member: {
      findUnique: jest.fn(async ({ where, select }) => {
        const member = members.get(where.uid);
        if (!member) return null;
        // The send reads the timestamps through the `activity` relation (MemberActivity), never off Member.
        expect(select).toEqual(expect.objectContaining({ activity: expect.anything() }));
        expect(select).not.toHaveProperty('lastSeenAt');
        const { lastSeenAt, profileUpdatedAt, ...row } = member;
        return { ...row, activity: lastSeenAt || profileUpdatedAt ? { lastSeenAt, profileUpdatedAt } : null };
      }),
    },
    teamActivity: { findUnique: jest.fn(async ({ where }) => teams.get(where.teamUid) ?? null) },
    activationEmailSend,
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const held: Array<() => void> = [];
      const tx = {
        activationEmailSend,
        $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          expect(strings.join('?')).toContain('pg_advisory_xact_lock(hashtext(');
          const key = String(values[0]);
          while (locks.has(key)) await locks.get(key);
          let release!: () => void;
          locks.set(key, new Promise<void>((resolve) => (release = resolve)));
          held.push(() => {
            locks.delete(key);
            release();
          });
          return [];
        }),
      };
      try {
        return await fn(tx);
      } finally {
        held.forEach((unlock) => unlock());
      }
    }),
  };
  const addMember = (uid: string, over: Partial<FakeMember> = {}) =>
    members.set(uid, {
      email: `${uid}@example.com`,
      hasInactiveEmail: false,
      deletedAt: null,
      lastSeenAt: null,
      profileUpdatedAt: null,
      notificationSetting: null,
      ...over,
    });
  return { prisma, members, teams, sends, addMember };
}

function setup(opts: { emailEnabled?: boolean } = {}) {
  const db = fakePrisma();
  const aws = {
    isEmailServiceEnabled: jest.fn(() => opts.emailEnabled ?? true),
    sendHtmlEmail: jest.fn().mockResolvedValue({ MessageId: 'm-1' }),
  };
  const analytics = { trackEvent: jest.fn().mockResolvedValue(undefined) };
  const service = new ActivationEmailService(db.prisma as never, aws as never, analytics as never);
  return { ...db, aws, analytics, service };
}

const input = (over: Partial<ActivationEmailInput> = {}): ActivationEmailInput => ({
  memberUid: 'm1',
  kind: 'new-roles',
  notSeenSince: daysAgo(30),
  profilePrompt: false,
  subject: 'New roles for you',
  preheader: 'Three roles match your profile',
  html: () => '<tr><td>Three roles</td></tr>',
  text: () => 'Three roles',
  ...over,
});

describe('ActivationEmailService.send (LAB-3506)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'activation-secret';
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.WEB_API_BASE_URL = 'https://api.example.com/';
    process.env.SES_SOURCE_EMAIL = 'labos@example.com';
    delete process.env.LABOS_EMAIL;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  describe('modes', () => {
    it('is a dry run by default: logged, SES not called, nothing recorded', async () => {
      delete process.env.ACTIVATION_EMAIL_DRY_RUN;
      delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
      const { service, aws, sends, addMember, prisma } = setup();
      addMember('m1');
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'dry-run' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(sends).toHaveLength(0);
    });

    it('treats any value but exactly false as a dry run', async () => {
      process.env.ACTIVATION_EMAIL_DRY_RUN = 'FALSE';
      const { service, aws, addMember } = setup();
      addMember('m1');
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'dry-run' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('a dry run still applies the rules and the cap, without claiming', async () => {
      delete process.env.ACTIVATION_EMAIL_DRY_RUN;
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push({ uid: 's0', memberUid: 'm1', kind: 'team-viewers', teamUid: 't1', sentAt: daysAgo(40) });
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      addMember('m2', { notificationSetting: { activationEmailsEnabled: false } });
      await expect(service.send(input({ memberUid: 'm2' }), NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'opted-out',
      });
      expect(sends).toHaveLength(1);
    });

    it('only previews when IS_EMAIL_ENABLED is off: SES not called, nothing recorded', async () => {
      const { service, aws, sends, addMember, prisma } = setup({ emailEnabled: false });
      addMember('m1');
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'preview' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(sends).toHaveLength(0);
    });

    it('throws before any email goes out without ACTIVATION_EMAIL_TOKEN_SECRET', async () => {
      delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      await expect(service.send(input(), NOW)).rejects.toThrow('ACTIVATION_EMAIL_TOKEN_SECRET');
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends).toHaveLength(0);
    });

    it('throws before any email goes out without WEB_API_BASE_URL (no List-Unsubscribe URL)', async () => {
      delete process.env.WEB_API_BASE_URL;
      const { service, aws, addMember } = setup();
      addMember('m1');
      await expect(service.send(input(), NOW)).rejects.toThrow('WEB_API_BASE_URL');
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });
  });

  describe('the email', () => {
    it('ends with the activation footer and carries the List-Unsubscribe headers', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1');
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      const sent = aws.sendHtmlEmail.mock.calls[0][0];
      expect(sent).toEqual(
        expect.objectContaining({ from: 'labos@example.com', to: ['m1@example.com'], subject: 'New roles for you' })
      );

      const unsubscribe = sent.headers['List-Unsubscribe'] as string;
      const match = /^<https:\/\/api\.example\.com\/v1\/activation-emails\/stop\?token=([^>]+)>$/.exec(unsubscribe);
      expect(match).not.toBeNull();
      const token = decodeURIComponent((match as RegExpExecArray)[1]);
      expect(verifyActivationEmailStopToken(token)).toEqual(
        expect.objectContaining({ memberUid: 'm1', emailHash: activationEmailHash('m1@example.com') })
      );
      expect(token).not.toContain('m1@example.com');
      expect(sent.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

      const stopUrl = `https://ui.example.com/settings/email/stop?token=${encodeURIComponent(
        token
      )}&utm_source=activation_email&utm_medium=email`;
      expect(sent.html).toContain('<tr><td>Three roles</td></tr>');
      expect(sent.html).toContain('>Cheers,</p>');
      expect(sent.html).toContain('>The LabOS Team</p>');
      expect(sent.html).toContain(
        '>You received this email because you are a member of the Protocol Labs network.</p>'
      );
      // LAB-3504: the footer redrawn after LAB-3506: "Manage preferences" and "Unsubscribe" (the same stop link).
      const preferencesUrl = 'https://ui.example.com/settings/email?utm_source=activation_email&utm_medium=email';
      expect(sent.html).toMatch(
        new RegExp(`<a href="${escapeRegExp(preferencesUrl.replace(/&/g, '&amp;'))}"[^>]*>Manage preferences</a>`)
      );
      expect(sent.html).toMatch(
        new RegExp(`<a href="${escapeRegExp(stopUrl.replace(/&/g, '&amp;'))}"[^>]*>Unsubscribe</a>`)
      );
      expect(sent.html).not.toContain('Stop these emails');
      expect(sent.html).not.toContain('email preferences');
      expect(sent.html).toContain('font-size: 11px');
      expect(sent.html).toContain('Three roles match your profile');
      expect(sent.text).toBe(
        `Three roles\n\nCheers,\nThe LabOS Team\n\nYou received this email because you are a member of the Protocol Labs network.\nManage preferences: ${preferencesUrl}\nUnsubscribe: ${stopUrl}\n`
      );
    });

    it('BCCs LABOS_EMAIL on an F1 send, and not when it is unset or it is the recipient', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1');
      addMember('m2');
      addMember('m3');
      process.env.LABOS_EMAIL = '  labos-copy@example.com  ';
      await service.send(input({ memberUid: 'm1', kind: 'team-viewers', teamUid: 't1' }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: ['labos-copy@example.com'] }));

      aws.sendHtmlEmail.mockClear();
      process.env.LABOS_EMAIL = 'm2@example.com';
      await service.send(input({ memberUid: 'm2', kind: 'team-viewers', teamUid: 't1' }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: [] }));

      aws.sendHtmlEmail.mockClear();
      delete process.env.LABOS_EMAIL;
      await service.send(input({ memberUid: 'm3', kind: 'new-roles' }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: [] }));
    });

    it('records the send with kind and team', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      await service.send(input({ kind: 'team-viewers', teamUid: 't1' }), NOW);
      expect(sends).toEqual([
        expect.objectContaining({ memberUid: 'm1', kind: 'team-viewers', teamUid: 't1', sentAt: NOW }),
      ]);
    });
  });

  describe('activation-email-sent (LAB-3504)', () => {
    const f1 = () =>
      input({
        kind: 'team-viewers',
        teamUid: 't1',
        trackProperties: { viewerCount: 3, investorCount: 1, missing: ['focusAreas'] },
      });

    it('is tracked once after SES accepts the email, with kind, team and the caller properties', async () => {
      const { service, analytics, addMember } = setup();
      addMember('m1');
      await expect(service.send(f1(), NOW)).resolves.toEqual({ status: 'sent' });
      expect(analytics.trackEvent).toHaveBeenCalledTimes(1);
      expect(analytics.trackEvent).toHaveBeenCalledWith({
        name: 'activation-email-sent',
        distinctId: 'm1',
        properties: { kind: 'team-viewers', teamUid: 't1', viewerCount: 3, investorCount: 1, missing: ['focusAreas'] },
      });
    });

    it.each([
      ['a dry run', { dryRun: true }],
      ['a preview', { emailEnabled: false }],
      ['an SES failure', { sesFails: true }],
      ['a skip', { optedOut: true }],
    ])(
      'is not tracked for %s',
      async (_label, opts: { dryRun?: boolean; emailEnabled?: boolean; sesFails?: boolean; optedOut?: boolean }) => {
        if (opts.dryRun) process.env.ACTIVATION_EMAIL_DRY_RUN = 'true';
        const { service, analytics, aws, addMember } = setup({ emailEnabled: opts.emailEnabled });
        addMember('m1', opts.optedOut ? { notificationSetting: { activationEmailsEnabled: false } } : {});
        if (opts.sesFails) aws.sendHtmlEmail.mockRejectedValueOnce(new Error('ses down'));
        await service.send(f1(), NOW);
        expect(analytics.trackEvent).not.toHaveBeenCalled();
      }
    );

    it('a tracking failure does not change the result', async () => {
      const { service, analytics, addMember } = setup();
      addMember('m1');
      analytics.trackEvent.mockRejectedValueOnce(new Error('posthog down'));
      await expect(service.send(f1(), NOW)).resolves.toEqual({ status: 'sent' });
      analytics.trackEvent.mockImplementationOnce(() => {
        throw new Error('sync throw');
      });
      addMember('m2');
      await expect(service.send({ ...f1(), memberUid: 'm2' }, NOW)).resolves.toEqual({ status: 'sent' });
    });
  });

  describe('skip reasons', () => {
    it.each([
      ['no email', { email: null }],
      ['an inactive email', { hasInactiveEmail: true }],
      ['a deleted member', { deletedAt: daysAgo(1) }],
    ])('skips %s with no-email', async (_label, over) => {
      const { service, aws, addMember } = setup();
      addMember('m1', over as Partial<FakeMember>);
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'no-email' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('skips an unknown member with no-email', async () => {
      const { service } = setup();
      await expect(service.send(input({ memberUid: 'ghost' }), NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'no-email',
      });
    });

    it('skips a member who turned activation emails off with opted-out', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1', { notificationSetting: { activationEmailsEnabled: false } });
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'opted-out' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('sends to a member with a setting row that has them on', async () => {
      const { service, addMember } = setup();
      addMember('m1', { notificationSetting: { activationEmailsEnabled: true } });
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'sent' });
    });

    it('skips a member picked as inactive since 30 days ago who visited yesterday with came-back', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1', { lastSeenAt: daysAgo(1) });
      await expect(service.send(input({ notSeenSince: daysAgo(30) }), NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'came-back',
      });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('never skips came-back when the caller gives no cut-off (F1 with ACTIVATION_F1_INACTIVE_DAYS unset)', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1', { lastSeenAt: NOW });
      await expect(service.send(input({ notSeenSince: null }), NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
    });

    it('counts a visit exactly at the cut-off as came-back, and one before it as still inactive', async () => {
      const { service, addMember } = setup();
      addMember('m1', { lastSeenAt: daysAgo(30) });
      await expect(service.send(input({ notSeenSince: daysAgo(30) }), NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'came-back',
      });
      addMember('m2', { lastSeenAt: daysAgo(31) });
      await expect(service.send(input({ memberUid: 'm2', notSeenSince: daysAgo(30) }), NOW)).resolves.toEqual({
        status: 'sent',
      });
    });

    it('skips a profile prompt for a member who updated their profile 30 days ago', async () => {
      const { service, addMember } = setup();
      addMember('m1', { profileUpdatedAt: daysAgo(30) });
      await expect(service.send(input({ profilePrompt: true }), NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'profile-updated',
      });
    });

    it('does not pause an email that is not a profile prompt', async () => {
      const { service, addMember } = setup();
      addMember('m1', { profileUpdatedAt: daysAgo(30) });
      await expect(service.send(input({ profilePrompt: false }), NOW)).resolves.toEqual({ status: 'sent' });
    });

    it('skips F1 for a team updated last month with profile-updated', async () => {
      const { service, teams, addMember } = setup();
      addMember('m1');
      teams.set('t1', { profileUpdatedAt: daysAgo(30) });
      await expect(
        service.send(input({ kind: 'team-viewers', teamUid: 't1', profilePrompt: true }), NOW)
      ).resolves.toEqual({ status: 'skipped', reason: 'profile-updated' });
    });

    it('sends after the 90-day pause', async () => {
      const { service, teams, addMember } = setup();
      addMember('m1', { profileUpdatedAt: daysAgo(91) });
      teams.set('t1', { profileUpdatedAt: daysAgo(91) });
      await expect(
        service.send(input({ kind: 'team-viewers', teamUid: 't1', profilePrompt: true }), NOW)
      ).resolves.toEqual({ status: 'sent' });
    });
  });

  describe('one activation email per person per 90 days', () => {
    it('skips J3 with cap for a member who got F1 40 days ago', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      sends.push({ uid: 's0', memberUid: 'm1', kind: 'team-viewers', teamUid: 't1', sentAt: daysAgo(40) });
      await expect(service.send(input({ kind: 'new-roles' }), NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends).toHaveLength(1);
    });

    it('caps M1 (LAB-3547) on any activation email in 90 days, records it with no team and copies no one', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      process.env.LABOS_EMAIL = 'labos-copy@example.com';
      sends.push({ uid: 's0', memberUid: 'm1', kind: 'team-viewers', teamUid: 't1', sentAt: daysAgo(40) });
      const m1 = input({ kind: 'member-viewers', notSeenSince: null, profilePrompt: true });
      await expect(service.send(m1, NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      sends[0].sentAt = daysAgo(91);
      await expect(service.send(m1, NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: [] }));
      expect(sends[1]).toEqual(expect.objectContaining({ memberUid: 'm1', kind: 'member-viewers', teamUid: null }));
    });

    it('caps F1 for the same team inside 14 days and sends it again after that, or for another team', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      sends.push({ uid: 's0', memberUid: 'm1', kind: 'team-viewers', teamUid: 't1', sentAt: daysAgo(10) });
      await expect(service.send(input({ kind: 'team-viewers', teamUid: 't1' }), NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      await expect(service.send(input({ kind: 'team-viewers', teamUid: 't2' }), NOW)).resolves.toEqual({
        status: 'sent',
      });
      sends[0].sentAt = daysAgo(20);
      await expect(service.send(input({ kind: 'team-viewers', teamUid: 't1' }), NOW)).resolves.toEqual({
        status: 'sent',
      });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(2);
    });

    it('sends and records when the last activation email was 91 days ago', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      sends.push({ uid: 's0', memberUid: 'm1', kind: 'team-viewers', teamUid: 't1', sentAt: daysAgo(91) });
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      expect(sends).toHaveLength(2);
      expect(sends[1]).toEqual(expect.objectContaining({ memberUid: 'm1', kind: 'new-roles' }));
    });

    it('does not count another member’s send', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push({ uid: 's0', memberUid: 'm2', kind: 'new-roles', teamUid: null, sentAt: daysAgo(1) });
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'sent' });
    });

    it('returns failed and leaves no send row when SES rejects the email', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      aws.sendHtmlEmail.mockRejectedValueOnce(new Error('ses down'));
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'failed' });
      expect(sends).toHaveLength(0);
      // The slot is free again: the next try sends.
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'sent' });
      expect(sends).toHaveLength(1);
    });

    it('lets only one of two overlapping senders claim the member', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      const results = await Promise.all([
        service.send(input({ kind: 'team-viewers', teamUid: 't1' }), NOW),
        service.send(input({ kind: 'new-roles' }), NOW),
      ]);
      expect(results).toEqual(expect.arrayContaining([{ status: 'sent' }, { status: 'skipped', reason: 'cap' }]));
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      expect(sends).toHaveLength(1);
    });
  });
});
