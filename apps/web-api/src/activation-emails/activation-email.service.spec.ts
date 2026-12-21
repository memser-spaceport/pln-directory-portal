jest.mock('fs', () => ({ ...jest.requireActual('fs'), writeFileSync: jest.fn() }));

import { Logger } from '@nestjs/common';
import { ActivationEmailService, type ActivationEmailInput } from './activation-email.service';
import { ACTIVATION_EMAIL_KINDS } from './activation-emails.constants';
import { activationEmailHash, verifyActivationEmailStopToken } from './activation-email-token.util';

const DAY = 24 * 60 * 60 * 1000;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NOW = new Date('2026-12-02T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

/** A member plus their `MemberActivity` timestamps (no activity row when both are null). */
type FakeMember = {
  email: string | null;
  hasInactiveEmail: boolean;
  isServiceAccount: boolean;
  deletedAt: Date | null;
  lastSeenAt: Date | null;
  profileUpdatedAt: Date | null;
  notificationSetting: { activationEmailsEnabled: boolean } | null;
};
type FakeSend = {
  uid: string;
  memberUid: string;
  kind: string;
  teamUid: string | null;
  aboutMemberUid?: string | null;
  sentAt: Date;
};
type SendWhere = {
  memberUid?: string;
  kind?: string;
  teamUid?: string | null;
  aboutMemberUid?: string | null;
  sentAt?: { gt?: Date; gte?: Date };
  OR?: SendWhere[];
};

/** The `ActivationEmailSendWhereInput` subset the cap uses; any other key throws, so the fake never ignores a filter. */
function sendMatches(send: FakeSend, where: SendWhere): boolean {
  const unknown = Object.keys(where).filter(
    (key) => !['memberUid', 'kind', 'teamUid', 'aboutMemberUid', 'sentAt', 'OR'].includes(key)
  );
  if (unknown.length) throw new Error(`fake activationEmailSend.findFirst: unsupported where ${unknown.join(', ')}`);
  if (where.memberUid !== undefined && send.memberUid !== where.memberUid) return false;
  if (where.kind !== undefined && send.kind !== where.kind) return false;
  if (where.teamUid !== undefined && send.teamUid !== where.teamUid) return false;
  if (where.aboutMemberUid !== undefined && send.aboutMemberUid !== where.aboutMemberUid) return false;
  if (where.sentAt?.gt && !(send.sentAt.getTime() > where.sentAt.gt.getTime())) return false;
  if (where.sentAt?.gte && !(send.sentAt.getTime() >= where.sentAt.gte.getTime())) return false;
  if (where.OR && !where.OR.some((branch) => sendMatches(send, branch))) return false;
  return true;
}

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
    findFirst: jest.fn(async ({ where }: { where: SendWhere }) => {
      await tick();
      return sends.find((send) => sendMatches(send, where)) ?? null;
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
      isServiceAccount: false,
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

    it('treats any value but false as a dry run', async () => {
      process.env.ACTIVATION_EMAIL_DRY_RUN = 'yes';
      const { service, aws, addMember } = setup();
      addMember('m1');
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'dry-run' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('treats False as sending on', async () => {
      process.env.ACTIVATION_EMAIL_DRY_RUN = 'False';
      const { service, aws, addMember } = setup();
      addMember('m1');
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
    });

    it('a dry run still applies the rules and the cap, without claiming', async () => {
      delete process.env.ACTIVATION_EMAIL_DRY_RUN;
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push({ uid: 's0', memberUid: 'm1', kind: 'team-viewers', teamUid: 't1', sentAt: daysAgo(3) });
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
        expect.objectContaining({
          from: '"Protocol Labs - Member Services" <labos@example.com>',
          to: ['m1@example.com'],
          subject: 'New roles for you',
        })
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

    it('loads Inter up to 600, and 700 only for an email that asks for it', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1');
      addMember('m2');
      await service.send(input(), NOW);
      await service.send(input({ memberUid: 'm2', interBold: true }), NOW);
      const weights = aws.sendHtmlEmail.mock.calls.map(
        ([sent]) => /<link href="[^"]*family=Inter:wght@([\d;]+)&amp;family=Montserrat/.exec(sent.html)?.[1]
      );
      expect(weights).toEqual(['400;500;600', '400;500;600;700']);
    });

    it('BCCs LABOS_EMAIL on an F1 or M1 send, and not when it is unset, it is the recipient, or the email is J3 or T3', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1');
      addMember('m2');
      addMember('m3');
      addMember('m4');
      addMember('m5');
      process.env.LABOS_EMAIL = '  labos-copy@example.com  ';
      await service.send(input({ memberUid: 'm1', kind: 'team-viewers', teamUid: 't1' }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: ['labos-copy@example.com'] }));

      aws.sendHtmlEmail.mockClear();
      await service.send(input({ memberUid: 'm4', kind: 'member-viewers', notSeenSince: null }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: ['labos-copy@example.com'] }));

      aws.sendHtmlEmail.mockClear();
      process.env.LABOS_EMAIL = 'm2@example.com';
      await service.send(input({ memberUid: 'm2', kind: 'member-viewers', notSeenSince: null }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: [] }));

      aws.sendHtmlEmail.mockClear();
      process.env.LABOS_EMAIL = 'labos-copy@example.com';
      await service.send(input({ memberUid: 'm3', kind: 'new-roles' }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: [] }));

      aws.sendHtmlEmail.mockClear();
      addMember('m6');
      await service.send(input({ memberUid: 'm6', kind: 'viewed-member', aboutMemberUid: 'maya' }), NOW);
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: [] }));

      aws.sendHtmlEmail.mockClear();
      delete process.env.LABOS_EMAIL;
      await service.send(input({ memberUid: 'm5', kind: 'team-viewers', teamUid: 't1' }), NOW);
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

    it('skips a service account', async () => {
      const { service, aws, addMember } = setup();
      addMember('m1', { isServiceAccount: true });
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'service-account' });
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

  describe('the 7-day gap and each email’s repeat window (LAB-3566)', () => {
    const at = (iso: string) => new Date(iso);
    const f1 = (teamUid = 't1') => input({ kind: 'team-viewers', teamUid, notSeenSince: null });
    const j3 = () => input({ kind: 'new-roles' });
    const m1 = () => input({ kind: 'member-viewers', notSeenSince: null, profilePrompt: true });
    const sent = (uid: string, kind: string, sentAt: Date, teamUid: string | null = null): FakeSend => ({
      uid,
      memberUid: 'm1',
      kind,
      teamUid,
      sentAt,
    });

    it('AC1: F1 yesterday, then M1 today is skipped with cap', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      await expect(service.send(f1(), at('2026-12-01T09:00:05Z'))).resolves.toEqual({ status: 'sent' });
      await expect(service.send(m1(), at('2026-12-02T09:00:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      expect(sends).toHaveLength(1);
    });

    it('AC1 reversed: M1 yesterday, then F1 today is skipped with cap', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      await expect(service.send(m1(), at('2026-12-01T09:00:05Z'))).resolves.toEqual({ status: 'sent' });
      await expect(service.send(f1(), at('2026-12-02T09:00:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      expect(sends).toHaveLength(1);
    });

    it('AC2: the email skipped this week goes out at next week’s 09:00 run', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      // F1 Monday, the run took 40 s; J3 Tuesday and M1 Wednesday wait.
      await expect(service.send(f1(), at('2026-11-30T09:00:40Z'))).resolves.toEqual({ status: 'sent' });
      await expect(service.send(j3(), at('2026-12-01T09:00:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      await expect(service.send(m1(), at('2026-12-02T09:00:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      // Next Monday 09:00 is 40 s short of 7 x 24 h after the F1: another team's F1 still goes out.
      await expect(service.send(f1('t2'), at('2026-12-07T09:00:00Z'))).resolves.toEqual({ status: 'sent' });
      // Then M1 waits again, and goes out the Wednesday after.
      await expect(service.send(m1(), at('2026-12-09T09:00:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      await expect(service.send(m1(), at('2026-12-16T09:00:00Z'))).resolves.toEqual({ status: 'sent' });
      expect(sends.map((send) => send.kind)).toEqual(['team-viewers', 'team-viewers', 'member-viewers']);
    });

    it('AC3: a member who opts out before the next run is skipped with opted-out', async () => {
      const { service, aws, members, addMember } = setup();
      addMember('m1');
      await service.send(f1(), at('2026-11-30T09:00:40Z'));
      await expect(service.send(m1(), at('2026-12-02T09:00:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      (members.get('m1') as FakeMember).notificationSetting = { activationEmailsEnabled: false };
      await expect(service.send(m1(), at('2026-12-09T09:00:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'opted-out',
      });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
    });

    it('allows a send exactly 7 days minus 1 minute after the last one (7 UTC dates apart)', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push(sent('s0', 'new-roles', at('2026-11-25T09:01:00Z')));
      await expect(service.send(m1(), at('2026-12-02T09:00:00Z'))).resolves.toEqual({ status: 'sent' });
    });

    it('counts UTC dates over midnight: 6 days 23 hours is allowed 7 dates apart and capped 6 dates apart', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push(sent('s0', 'new-roles', at('2026-11-25T23:30:00Z')));
      await expect(service.send(m1(), at('2026-12-02T22:30:00Z'))).resolves.toEqual({ status: 'sent' });

      addMember('m2');
      sends.push({ ...sent('s1', 'new-roles', at('2026-11-26T00:30:00Z')), memberUid: 'm2' });
      await expect(service.send({ ...m1(), memberUid: 'm2' }, at('2026-12-02T23:30:00Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
    });

    it('caps a send at 00:00 UTC of the 6th date before today, and not one a millisecond earlier', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push(sent('s0', 'team-viewers', at('2026-11-26T00:00:00.000Z'), 't9'));
      await expect(service.send(m1(), at('2026-12-02T23:59:59Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'cap',
      });
      sends[0].sentAt = at('2026-11-25T23:59:59.999Z');
      await expect(service.send(m1(), at('2026-12-02T23:59:59Z'))).resolves.toEqual({ status: 'sent' });
    });

    it.each([
      ['M1', m1, 'member-viewers'],
      ['J3', j3, 'new-roles'],
    ] as const)(
      'caps %s 8 days after the last one of its kind, sends it 30 UTC dates later',
      async (_l, make, kind) => {
        const { service, sends, addMember } = setup();
        addMember('m1');
        sends.push(sent('s0', kind, daysAgo(8)));
        await expect(service.send(make(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
        // 2026-11-03 is the 29th date before 2026-12-02: still inside the 30 dates.
        sends[0].sentAt = at('2026-11-03T00:00:00Z');
        await expect(service.send(make(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
        sends[0].sentAt = at('2026-11-02T23:59:59Z');
        await expect(service.send(make(), NOW)).resolves.toEqual({ status: 'sent' });
      }
    );

    it('tells why a send would be skipped, and sends and records nothing (LAB-3598)', async () => {
      const { service, sends, addMember, aws } = setup();
      for (const uid of ['m1', 'm2']) addMember(uid);
      sends.push(sent('s0', 'member-viewers', daysAgo(3)));
      await expect(service.skipReason(j3(), NOW)).resolves.toBe('cap');
      await expect(service.skipReason({ ...j3(), memberUid: 'm2' }, NOW)).resolves.toBeNull();
      await expect(service.skipReason({ ...j3(), memberUid: 'nobody' }, NOW)).resolves.toBe('no-email');
      expect(sends).toHaveLength(1);
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('sends T3 once per viewer and viewed member, ever, and records the viewed member (LAB-3626)', async () => {
      const t3 = (aboutMemberUid?: string) => input({ kind: 'viewed-member', aboutMemberUid });
      const { service, sends, addMember } = setup();
      addMember('m1');
      addMember('m2');
      await expect(service.send(t3('maya'), daysAgo(400))).resolves.toEqual({ status: 'sent' });
      expect(sends[0]).toEqual(
        expect.objectContaining({ kind: 'viewed-member', aboutMemberUid: 'maya', teamUid: null })
      );

      await expect(service.send(t3('maya'), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      // With no viewed member the rule cannot tell them apart, so any earlier T3 blocks.
      await expect(service.send(t3(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(service.send({ ...t3('maya'), memberUid: 'm2' }, NOW)).resolves.toEqual({ status: 'sent' });
      await expect(service.send(t3('sam'), NOW)).resolves.toEqual({ status: 'sent' });
    });

    it('does not repeat-cap M1 or J3 on the other kind past the gap', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push(sent('s0', 'new-roles', daysAgo(8)));
      await expect(service.send(m1(), NOW)).resolves.toEqual({ status: 'sent' });
      addMember('m2');
      sends.push({ ...sent('s1', 'member-viewers', daysAgo(8)), memberUid: 'm2' });
      await expect(service.send({ ...j3(), memberUid: 'm2' }, NOW)).resolves.toEqual({ status: 'sent' });
    });

    it('has no 90-day cap: F1 40 days ago blocks neither J3 nor M1', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      addMember('m2');
      process.env.LABOS_EMAIL = 'labos-copy@example.com';
      sends.push(sent('s0', 'team-viewers', daysAgo(40), 't1'));
      sends.push({ ...sent('s1', 'team-viewers', daysAgo(40), 't1'), memberUid: 'm2' });
      await expect(service.send(j3(), NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenLastCalledWith(expect.objectContaining({ bcc: [] }));
      await expect(service.send({ ...m1(), memberUid: 'm2' }, NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenLastCalledWith(expect.objectContaining({ bcc: ['labos-copy@example.com'] }));
      expect(sends[3]).toEqual(expect.objectContaining({ memberUid: 'm2', kind: 'member-viewers', teamUid: null }));
    });

    it('caps F1 for the same team inside 14 days, not for another team past the gap', async () => {
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      sends.push(sent('s0', 'team-viewers', daysAgo(10), 't1'));
      await expect(service.send(f1('t1'), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(service.send(f1('t2'), NOW)).resolves.toEqual({ status: 'sent' });

      addMember('m2');
      sends.push({ ...sent('s1', 'team-viewers', daysAgo(15), 't1'), memberUid: 'm2' });
      await expect(service.send({ ...f1('t1'), memberUid: 'm2' }, NOW)).resolves.toEqual({ status: 'sent' });
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(2);
    });

    it('caps "update your team" on 14 UTC dates for the lead, whatever the team (LAB-3606)', async () => {
      const update = (memberUid: string, teamUid: string) =>
        input({ memberUid, kind: 'team-update', teamUid, notSeenSince: null, profilePrompt: false });
      const { service, sends, addMember } = setup();
      const now = at('2026-12-14T14:00:00Z');
      for (const [uid, sentAt] of [
        ['m1', '2026-12-01T00:00:00Z'],
        // 14 dates ago, one minute short of 14 x 24 h: the weekly cron must not slip.
        ['m2', '2026-11-30T14:01:00Z'],
      ]) {
        addMember(uid);
        sends.push({ ...sent(`s-${uid}`, 'team-update', at(sentAt), 't1'), memberUid: uid });
      }
      await expect(service.send(update('m1', 't1'), now)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(service.send(update('m1', 't2'), now)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(service.send(update('m2', 't1'), now)).resolves.toEqual({ status: 'sent' });
    });

    it('caps T2 about the same team forever, not about another team past the gap (LAB-3625)', async () => {
      const t2 = (teamUid?: string) =>
        input({ kind: 'viewed-team', teamUid, notSeenSince: null, profilePrompt: false });
      const { service, aws, sends, addMember } = setup();
      addMember('m1');
      sends.push(sent('s0', 'viewed-team', daysAgo(400), 't1'));
      // Past the 30-day T2/T3 window (LAB-3624), so only the per-team rule can block t2.
      sends.push(sent('s1', 'viewed-team', daysAgo(31), 't2'));
      // Another kind about the same team does not count as T2.
      sends.push(sent('s2', 'team-viewers', daysAgo(9), 't3'));
      await expect(service.send(t2('t1'), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(service.send(t2('t2'), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      // With no team, any earlier T2 blocks.
      await expect(service.skipReason(t2(), NOW)).resolves.toBe('cap');
      await expect(service.send(t2('t3'), NOW)).resolves.toEqual({ status: 'sent' });
      expect(sends.find((send) => send.uid !== 's0' && send.teamUid === 't3' && send.kind === 'viewed-team')).toEqual(
        expect.objectContaining({ memberUid: 'm1', sentAt: NOW })
      );
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
    });

    describe('T2 and T3 together at most once in 30 UTC dates (LAB-3624)', () => {
      const t2 = (teamUid = 'acme') => input({ kind: 'viewed-team', teamUid, notSeenSince: null });
      const t3 = (aboutMemberUid = 'maya') => input({ kind: 'viewed-member', aboutMemberUid, notSeenSince: null });
      const about = (send: FakeSend, aboutMemberUid: string): FakeSend => ({ ...send, aboutMemberUid });

      it('a T2 20 UTC dates ago blocks T3 today, and a T3 10 UTC dates ago blocks T2', async () => {
        const { service, sends, addMember } = setup();
        addMember('m1');
        sends.push(sent('s0', 'viewed-team', daysAgo(20), 'beta'));
        await expect(service.send(t3(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
        await expect(service.send(t2(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });

        sends.splice(0, sends.length, about(sent('s1', 'viewed-member', daysAgo(10)), 'sam'));
        await expect(service.send(t2(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
        await expect(service.send(t3(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      });

      it.each([
        ['T2', (send: FakeSend) => send, 'viewed-team'],
        ['T3', (send: FakeSend) => about(send, 'sam'), 'viewed-member'],
      ])(
        'counts UTC dates: a %s at 00:00 UTC 29 dates ago blocks, one a millisecond earlier does not',
        async (_name, make, kind) => {
          const { service, sends, addMember } = setup();
          addMember('m1');
          sends.push(make(sent('s0', kind, at('2026-11-03T00:00:00Z'), 'beta')));
          await expect(service.skipReason(t2(), NOW)).resolves.toBe('cap');
          await expect(service.skipReason(t3(), NOW)).resolves.toBe('cap');
          sends[0].sentAt = at('2026-11-02T23:59:59.999Z');
          await expect(service.send(t3(), NOW)).resolves.toEqual({ status: 'sent' });
          sends.splice(1);
          await expect(service.send(t2(), NOW)).resolves.toEqual({ status: 'sent' });
        }
      );

      it('does not touch the other kinds: T2 or T3 8 days ago blocks no F1, J3, M1 or update, and they block no T2 or T3', async () => {
        const { service, sends, addMember } = setup();
        const others = [f1(), j3(), m1(), input({ kind: 'team-update', teamUid: 't1', notSeenSince: null })];
        for (const [i, other] of others.entries()) {
          const uid = `o${i}`;
          addMember(uid);
          sends.push({ ...sent(`s${i}`, i % 2 ? 'viewed-team' : 'viewed-member', daysAgo(8), 'beta'), memberUid: uid });
          await expect(service.send({ ...other, memberUid: uid }, NOW)).resolves.toEqual({ status: 'sent' });
        }
        for (const [i, kind] of ['team-viewers', 'new-roles', 'member-viewers', 'team-update'].entries()) {
          const uid = `p${i}`;
          addMember(uid);
          sends.push({ ...sent(`q${i}`, kind, daysAgo(8), 't1'), memberUid: uid });
          await expect(service.send({ ...(i % 2 ? t2() : t3()), memberUid: uid }, NOW)).resolves.toEqual({
            status: 'sent',
          });
        }
      });
    });

    describe('the Candidates launch (LAB-3728)', () => {
      const launch = () => input({ kind: 'candidates-launch', notSeenSince: null });

      it('goes out the day after any other activation email', async () => {
        for (const kind of ACTIVATION_EMAIL_KINDS.filter((other) => other !== 'candidates-launch')) {
          const { service, sends, addMember } = setup();
          addMember('m1');
          sends.push(sent('s0', kind, daysAgo(1)), sent('s1', kind, NOW));
          await expect(service.skipReason(launch(), NOW)).resolves.toBeNull();
          await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'sent' });
        }
      });

      it('goes to a member once, ever', async () => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        sends.push(sent('s0', 'candidates-launch', daysAgo(900)));
        await expect(service.skipReason(launch(), NOW)).resolves.toBe('cap');
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
        expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      });

      it('counts for the gap of every other kind, and not past it', async () => {
        for (const kind of ACTIVATION_EMAIL_KINDS.filter((other) => other !== 'candidates-launch')) {
          const { service, sends, addMember } = setup();
          addMember('m1');
          const other = input({ kind, teamUid: 't1', aboutMemberUid: 'maya', notSeenSince: null });
          sends.push(sent('s0', 'candidates-launch', daysAgo(1)));
          await expect(service.skipReason(other, NOW)).resolves.toBe('cap');
          sends[0].sentAt = daysAgo(8);
          await expect(service.skipReason(other, NOW)).resolves.toBeNull();
        }
      });

      it('is claimed by only one of two overlapping senders', async () => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        const results = await Promise.all([service.send(launch(), NOW), service.send(launch(), NOW)]);
        expect(results).toEqual(expect.arrayContaining([{ status: 'sent' }, { status: 'skipped', reason: 'cap' }]));
        expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
        expect(sends).toHaveLength(1);
      });

      const serverError = () => Object.assign(new Error('SES'), { statusCode: 503, code: 'ServiceUnavailable' });

      it('sends without SDK retries, and keeps the claim when SES gives a 5xx: failed, send-unconfirmed', async () => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        aws.sendHtmlEmail.mockRejectedValueOnce(serverError());
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed', reason: 'send-unconfirmed' });
        expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0 }));
        expect(sends).toHaveLength(1);
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
        expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      });

      it('releases the claim on a 4xx: failed, and the next try sends', async () => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        aws.sendHtmlEmail.mockRejectedValueOnce(
          Object.assign(new Error('SES'), { statusCode: 400, code: 'Throttling' })
        );
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed' });
        expect(sends).toHaveLength(0);
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'sent' });
      });

      // Error shapes as aws-sdk v2 (2.1692) gives them for a local fake HTTP server, not made up (LAB-3728).
      const sdkError = (fields: Record<string, unknown>) => Object.assign(new Error('x'), fields);
      const maybeSentCases: Array<[string, Record<string, unknown>]> = [
        ['a 503 with an HTML body: message null, numeric code', { message: null, code: 503, statusCode: 503 }],
        ['a 500 with XML', { message: 'We are down', code: 'InternalFailure', statusCode: 500 }],
        ['a 200 whose body cannot be read', { message: 'Unclosed root tag', code: 'XMLParserError', statusCode: 200 }],
        [
          'a 200 whose body came too late',
          { message: 'Connection timed out after 500ms', code: 'TimeoutError', statusCode: 200 },
        ],
        ['a dropped connection', { message: 'socket hang up', code: 'TimeoutError' }],
        ['a reset connection', { message: 'read ECONNRESET', code: 'ECONNRESET' }],
        [
          'a message that only mentions a certificate',
          { message: "Parse error near 'certificate has expired'", code: 'NetworkingError' },
        ],
        ['a 3xx', { message: null, code: 302, statusCode: 302 }],
        [
          'a reset during the TLS handshake (not clearly a refused certificate)',
          {
            message: 'Client network socket disconnected before secure TLS connection was established',
            code: 'NetworkingError',
          },
        ],
      ];
      const notSentCases: Array<[string, Record<string, unknown>]> = [
        ['a 400 with an empty body: message null, numeric code', { message: null, code: 400, statusCode: 400 }],
        ['a 400 Throttling', { message: 'Rate exceeded', code: 'Throttling', statusCode: 400 }],
        [
          'credentials, whose endpoint answered 500',
          { message: 'Missing credentials in config', code: 'CredentialsError', statusCode: 500 },
        ],
        [
          'credentials, whose endpoint could not be reached',
          { code: 'CredentialsError', syscall: 'connect', errno: -61 },
        ],
        [
          'the SDK connect timeout',
          { message: 'Socket timed out without establishing a connection', code: 'TimeoutError' },
        ],
        [
          'an OS connect timeout',
          { message: 'connect ETIMEDOUT 10.255.255.1:443', code: 'TimeoutError', errno: -60, syscall: 'connect' },
        ],
        ['a self-signed certificate', { message: 'self-signed certificate', code: 'NetworkingError' }],
        ['an expired certificate', { message: 'certificate has expired', code: 'NetworkingError' }],
        [
          'a certificate for another host',
          {
            message: "Hostname/IP does not match certificate's altnames: IP: 127.0.0.1 is not in the cert's list: ",
            code: 'NetworkingError',
          },
        ],
        [
          'an unknown host (UnknownEndpoint, the SDK code for any socket error with an errno, from getaddrinfo)',
          {
            message: 'Inaccessible host',
            code: 'UnknownEndpoint',
            originalError: { code: 'NetworkingError', errno: -3001, syscall: 'getaddrinfo' },
          },
        ],
      ];
      // UnknownEndpoint and NetworkingError say nothing about when it broke; the syscall does.
      const unknownEndpoint = (syscall: string, errno: number) => ({
        message: 'Inaccessible host',
        code: 'UnknownEndpoint',
        originalError: { code: 'NetworkingError', errno, syscall },
      });
      maybeSentCases.push(
        ['no route while reading the answer', unknownEndpoint('read', -65)],
        ['the network going down mid-call', unknownEndpoint('read', -50)],
        ['a connection aborted while writing', unknownEndpoint('write', -53)],
        ['a write to a closed connection', { message: 'write EPIPE', code: 'TimeoutError', syscall: 'write' }]
      );
      const refused = { code: 'ECONNREFUSED', syscall: 'connect' };
      notSentCases.push(
        ['a refused connection', unknownEndpoint('connect', -61)],
        [
          'a TLS handshake that failed (EPROTO, which Node reports as a write)',
          {
            ...unknownEndpoint('write', -71),
            originalError: {
              code: 'NetworkingError',
              errno: -71,
              syscall: 'write',
              message: 'write EPROTO 40224BF801000000:error:0A00010B:SSL routines:ssl3_get_record:wrong version number',
            },
          },
        ],
        ['a host refused on every address', { message: '', code: 'NetworkingError', errors: [refused, refused] }],
        ['no region: no request was made', { message: 'Missing region in config', code: 'ConfigError' }],
        ['a mail that could not be built', { message: 'ENOENT: no such file', code: 'ENOENT', syscall: 'open' }]
      );
      // Written out, not read from the service: a code dropped from its list must fail here.
      const notConnectedCodes = [
        'ECONNREFUSED',
        'ENOTFOUND',
        'EAI_AGAIN',
        'EHOSTUNREACH',
        'ENETUNREACH',
        'CERT_HAS_EXPIRED',
        'CERT_NOT_YET_VALID',
        'DEPTH_ZERO_SELF_SIGNED_CERT',
        'SELF_SIGNED_CERT_IN_CHAIN',
        'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
        'ERR_TLS_CERT_ALTNAME_INVALID',
      ];

      // Written out, as Node and OpenSSL word them.
      const refusedCertificateMessages = [
        'self-signed certificate',
        'self signed certificate in certificate chain',
        'certificate has expired',
        'certificate is not yet valid',
        'unable to verify the first certificate',
        'unable to get local issuer certificate',
        'unable to get issuer certificate',
        "Hostname/IP does not match certificate's altnames: Host: ses.example is not in the cert's altnames: DNS:other.example",
      ];

      it.each(maybeSentCases)('keeps the claim after %s', async (_name, fields) => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        aws.sendHtmlEmail.mockRejectedValueOnce(sdkError(fields));
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed', reason: 'send-unconfirmed' });
        expect(sends).toHaveLength(1);
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      });

      it.each(notSentCases)('releases the claim after %s', async (_name, fields) => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        aws.sendHtmlEmail.mockRejectedValueOnce(sdkError(fields));
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed' });
        expect(sends).toHaveLength(0);
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'sent' });
      });

      it.each(notConnectedCodes)(
        'releases the claim for a socket error with the code %s (EAI_AGAIN: a DNS server that did not answer)',
        async (code) => {
          const { service, aws, sends, addMember } = setup();
          addMember('m1');
          aws.sendHtmlEmail.mockRejectedValueOnce(sdkError({ code: 'NetworkingError', originalError: { code } }));
          await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed' });
          expect(sends).toHaveLength(0);
        }
      );

      it.each(refusedCertificateMessages)(
        'releases the claim for a certificate the SDK reports as "%s"',
        async (message) => {
          const { service, aws, sends, addMember } = setup();
          addMember('m1');
          aws.sendHtmlEmail.mockRejectedValueOnce(sdkError({ message, code: 'NetworkingError' }));
          await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed' });
          expect(sends).toHaveLength(0);
        }
      );

      it('releases the claim for an error code with no wrapper, and still keeps it for a 5xx that carries one', async () => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        aws.sendHtmlEmail.mockRejectedValueOnce(sdkError({ code: 'CERT_HAS_EXPIRED' }));
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed' });
        expect(sends).toHaveLength(0);
        // A message that reads like a certificate error, from SES itself with an HTTP status: SES has the email.
        aws.sendHtmlEmail.mockRejectedValueOnce(
          sdkError({ message: 'certificate has expired', code: 'InternalFailure', statusCode: 500 })
        );
        await expect(service.send(launch(), NOW)).resolves.toEqual({ status: 'failed', reason: 'send-unconfirmed' });
        expect(sends).toHaveLength(1);
      });

      it('a message-less error of another kind releases the claim and returns failed', async () => {
        const { service, aws, sends, addMember } = setup();
        addMember('m1');
        aws.sendHtmlEmail.mockRejectedValueOnce(sdkError({ message: null, code: 400, statusCode: 400 }));
        await expect(service.send(input({ kind: 'new-roles' }), NOW)).resolves.toEqual({ status: 'failed' });
        expect(sends).toHaveLength(0);
        await expect(service.send(input({ kind: 'new-roles' }), NOW)).resolves.toEqual({ status: 'sent' });
      });

      it('leaves every other kind as before: a 5xx releases the claim, and the SDK keeps its default retries', async () => {
        for (const kind of ACTIVATION_EMAIL_KINDS.filter((other) => other !== 'candidates-launch')) {
          const { service, aws, sends, addMember } = setup();
          addMember('m1');
          const other = input({ kind, teamUid: 't1', aboutMemberUid: 'maya', notSeenSince: null });
          aws.sendHtmlEmail.mockRejectedValueOnce(serverError());
          await expect(service.send(other, NOW)).resolves.toEqual({ status: 'failed' });
          expect(sends).toHaveLength(0);
          // No `maxRetries` key at all, not `undefined`.
          expect(Object.keys(aws.sendHtmlEmail.mock.calls[0][0])).not.toContain('maxRetries');
        }
      });

      it('has no LABOS_EMAIL copy', async () => {
        process.env.LABOS_EMAIL = 'labos-copy@example.com';
        const { service, aws, addMember } = setup();
        addMember('m1');
        await service.send(launch(), NOW);
        expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ bcc: [] }));
      });
    });

    it('caps F1 with no team only by the gap', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push(sent('s0', 'team-viewers', daysAgo(8)));
      await expect(service.send(input({ kind: 'team-viewers', notSeenSince: null }), NOW)).resolves.toEqual({
        status: 'sent',
      });
    });

    it('does not count another member’s send', async () => {
      const { service, sends, addMember } = setup();
      addMember('m1');
      sends.push({ uid: 's0', memberUid: 'm2', kind: 'new-roles', teamUid: null, sentAt: daysAgo(1) });
      await expect(service.send(input(), NOW)).resolves.toEqual({ status: 'sent' });
    });

    describe('reading what SES threw (LAB-3728)', () => {
      const hostile = {
        get message(): string {
          throw new Error('getter');
        },
      };
      const thrown: Array<[string, unknown]> = [
        ['null', null],
        ['undefined', undefined],
        ['a string', 'ses down'],
        ['an object with no message', {}],
        ['a number', 500],
        ['a numeric code and no message', { message: null, code: 400 }],
      ];

      it.each(thrown)('never throws on %s: failed, and the claim is released', async (_name, error) => {
        for (const kind of ['new-roles', 'candidates-launch'] as const) {
          const { service, aws, sends, addMember } = setup();
          addMember('m1');
          aws.sendHtmlEmail.mockRejectedValueOnce(error);
          await expect(service.send(input({ kind, notSeenSince: null }), NOW)).resolves.toEqual({ status: 'failed' });
          expect(sends).toHaveLength(0);
        }
      });

      it('never throws on an object whose message getter throws: released, and for the launch kept (not clear)', async () => {
        const other = setup();
        other.addMember('m1');
        other.aws.sendHtmlEmail.mockRejectedValueOnce(hostile);
        await expect(other.service.send(input(), NOW)).resolves.toEqual({ status: 'failed' });
        expect(other.sends).toHaveLength(0);
        const launch = setup();
        launch.addMember('m1');
        launch.aws.sendHtmlEmail.mockRejectedValueOnce(hostile);
        await expect(
          launch.service.send(input({ kind: 'candidates-launch', notSeenSince: null }), NOW)
        ).resolves.toEqual({
          status: 'failed',
          reason: 'send-unconfirmed',
        });
        expect(launch.sends).toHaveLength(1);
      });

      it('logs the code when there is no message, and no email address either way', async () => {
        const logged: string[] = [];
        const spy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation((text: unknown) => void logged.push(String(text)));
        try {
          const { service, aws, addMember } = setup();
          addMember('m1');
          aws.sendHtmlEmail.mockRejectedValueOnce(
            Object.assign(new Error('x'), { message: null, code: 400, statusCode: 400 })
          );
          await service.send(input(), NOW);
          addMember('m2');
          aws.sendHtmlEmail.mockRejectedValueOnce(new Error('Email address is not verified: m2@example.com'));
          await service.send(input({ memberUid: 'm2' }), NOW);
          addMember('m3');
          aws.sendHtmlEmail.mockRejectedValueOnce(null);
          await service.send(input({ memberUid: 'm3' }), NOW);
        } finally {
          spy.mockRestore();
        }
        expect(logged[0]).toMatch(/failed: 400$/);
        expect(logged[1]).toMatch(/failed: Email address is not verified: \[email\]$/);
        expect(logged[2]).toMatch(/failed: null$/);
        expect(logged.join('\n')).not.toContain('@example.com');
      });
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
