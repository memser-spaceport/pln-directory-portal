import { Logger } from '@nestjs/common';
import { OfficeHoursEmailRunResponseSchema } from 'libs/contracts/src/schema/office-hours-email';
import {
  ActivationEmailService,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import type { MemberViewerRow } from '../member-viewers/member-viewers.service';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';

const NOW = new Date('2026-12-31T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type FakeRole = { teamLead?: boolean; endDate?: Date | null; teamStatus?: string };
type FakeMember = {
  uid: string;
  name?: string;
  deletedAt?: Date | null;
  accessLevel?: string | null;
  approval?: string | null;
  officeHours?: string | null;
  /** Effective permissions. Default: `oh.supply.write`. */
  permissions?: string[];
  isDirectoryAdmin?: boolean;
  /** Default: one current lead role on an ACTIVE team. */
  roles?: FakeRole[];
};

type RoleWhere = {
  teamLead: boolean;
  OR: Array<{ endDate: null | { gt: Date } }>;
  team: { status: { not: string } };
};

/** Applies the runner's own `teamMemberRoles` filter; any other key throws, so the fake never ignores a condition. */
function roleMatches(role: FakeRole, where: RoleWhere): boolean {
  const unknown = Object.keys(where).filter((key) => !['teamLead', 'OR', 'team'].includes(key));
  if (unknown.length) throw new Error(`fake teamMemberRoles: unsupported where ${unknown.join(', ')}`);
  const endDate = role.endDate ?? null;
  return (
    (role.teamLead ?? true) === where.teamLead &&
    where.OR.some((branch) =>
      branch.endDate === null ? endDate === null : endDate !== null && endDate > branch.endDate.gt
    ) &&
    (role.teamStatus ?? 'ACTIVE') !== where.team.status.not
  );
}

function setup(opts: {
  /** Different signed-in viewers per profile (one `viewerRows` row each). */
  viewers: Record<string, number>;
  members?: FakeMember[];
  results?: Record<string, ActivationEmailResult | Error>;
}) {
  const members = new Map(
    (opts.members ?? Object.keys(opts.viewers).map((uid): FakeMember => ({ uid }))).map((m) => [m.uid, m])
  );
  const memberViewers = {
    viewerRows: jest.fn(
      async (scope: string[] | null): Promise<MemberViewerRow[]> =>
        Object.entries(opts.viewers)
          .filter(([uid]) => !scope || scope.includes(uid))
          .flatMap(([profileUid, count]) =>
            // Every viewer came back several times: `views` must not count as viewers.
            Array.from({ length: count }, (_, i) => ({ profileUid, memberUid: `v${i}`, views: 9, lastViewedAt: NOW }))
          )
    ),
    outsideRows: jest.fn(async () => Object.keys(opts.viewers).map((profileUid) => ({ profileUid, count: 50 }))),
  };
  const prisma = {
    member: {
      findMany: jest.fn(async ({ where, select }) =>
        (where.uid.in as string[])
          .map((uid) => members.get(uid))
          .filter((m): m is FakeMember => Boolean(m))
          .map((m) => ({
            uid: m.uid,
            name: m.name ?? `Name ${m.uid}`,
            deletedAt: m.deletedAt ?? null,
            accessLevel: m.accessLevel ?? null,
            officeHours: m.officeHours ?? null,
            memberApproval: m.approval ? { state: m.approval } : null,
            teamMemberRoles: (m.roles ?? [{}])
              .filter((role) => roleMatches(role, select.teamMemberRoles.where))
              .map((_, i) => ({ teamUid: `t${i}` })),
          }))
      ),
      findFirst: jest.fn(async ({ where }) => {
        const { uid, ...rest } = where;
        expect(rest).toEqual(directoryAdminMemberWhere());
        return members.get(uid)?.isDirectoryAdmin ? { uid } : null;
      }),
      findUnique: jest.fn(async ({ where }) => ({ email: `${where.uid}@example.com` })),
    },
  };
  const sent: ActivationEmailInput[] = [];
  const activationEmails = {
    send: jest.fn(async (input: ActivationEmailInput): Promise<ActivationEmailResult> => {
      sent.push(input);
      const result = opts.results?.[input.memberUid];
      if (result instanceof Error) throw result;
      return result ?? { status: 'sent' };
    }),
  };
  const aws = { isEmailServiceEnabled: jest.fn(() => true) };
  const accessControl = {
    hasPermission: jest.fn(async (uid: string, code: string) => ({
      allowed: (members.get(uid)?.permissions ?? ['oh.supply.write']).includes(code),
    })),
  };
  const runner = new OfficeHoursEmailRunner(
    prisma as never,
    memberViewers as never,
    activationEmails as never,
    aws as never,
    accessControl as never
  );
  return { runner, memberViewers, prisma, accessControl, sent };
}

const statuses = (result: Awaited<ReturnType<OfficeHoursEmailRunner['run']>>) =>
  Object.fromEntries(result.members.map((m) => [m.memberUid, m.status]));

describe('OfficeHoursEmailRunner (LAB-3596)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    delete process.env.ACTIVATION_F4_MEMBER_UIDS;
    delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('mails a team lead with 2 viewers, and not one with 1 (repeat views and visitors do not count)', async () => {
    const { runner, sent } = setup({ viewers: { two: 2, one: 1 } });
    const cron = await runner.run({}, NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['two']);
    expect(cron.mode).toBe('send');
    expect(cron.members).toEqual([
      { memberUid: 'two', memberName: 'Name two', status: 'ran', viewerCount: 2, recipient: { status: 'sent' } },
    ]);

    const asked = await runner.run({ memberUids: ['two', 'one'] }, NOW);
    expect(statuses(asked)).toEqual({ two: 'ran', one: 'too-few-viewers' });
    expect(sent.map((input) => input.memberUid)).toEqual(['two', 'two']);
  });

  it('skips a member who has Office Hours; a blank value is no Office Hours', async () => {
    const { runner, sent } = setup({
      viewers: { has: 5, blank: 5, none: 5 },
      members: [
        { uid: 'has', officeHours: 'https://calendly.com/has' },
        { uid: 'blank', officeHours: '  ' },
        { uid: 'none', officeHours: null },
      ],
    });
    expect(statuses(await runner.run({}, NOW))).toEqual({ has: 'has-office-hours', blank: 'ran', none: 'ran' });
    expect(sent.map((input) => input.memberUid)).toEqual(['blank', 'none']);
  });

  it('mails only current leads of a live team (the F1 rule)', async () => {
    const { runner, sent } = setup({
      viewers: { none: 5, member: 5, ended: 5, dead: 5, ending: 5, second: 5 },
      members: [
        { uid: 'none', roles: [] },
        { uid: 'member', roles: [{ teamLead: false }] },
        { uid: 'ended', roles: [{ endDate: daysAgo(1) }] },
        { uid: 'dead', roles: [{ teamStatus: 'INACTIVE' }] },
        { uid: 'ending', roles: [{ endDate: new Date(NOW.getTime() + DAY) }] },
        { uid: 'second', roles: [{ teamLead: false }, {}, {}] },
      ],
    });
    expect(statuses(await runner.run({}, NOW))).toEqual({
      none: 'not-team-lead',
      member: 'not-team-lead',
      ended: 'not-team-lead',
      dead: 'not-team-lead',
      ending: 'ran',
      second: 'ran',
    });
    // One email for a lead of two teams.
    expect(sent.map((input) => input.memberUid)).toEqual(['ending', 'second']);
  });

  it('skips deleted and rejected (either model) members', async () => {
    const { runner, sent } = setup({
      viewers: { gone: 5, level: 5, approval: 5, ok: 5 },
      members: [
        { uid: 'gone', deletedAt: daysAgo(1) },
        { uid: 'level', accessLevel: 'Rejected' },
        { uid: 'approval', approval: 'REJECTED' },
        { uid: 'ok', accessLevel: 'L4', approval: 'APPROVED' },
      ],
    });
    expect(statuses(await runner.run({}, NOW))).toEqual({
      gone: 'unknown-member',
      level: 'rejected',
      approval: 'rejected',
      ok: 'ran',
    });
    expect(sent.map((input) => input.memberUid)).toEqual(['ok']);
  });

  it('skips a lead who cannot set up Office Hours; a directory admin can without the permission', async () => {
    const { runner, sent } = setup({
      viewers: { can: 2, cannot: 2, reader: 2, admin: 2 },
      members: [
        { uid: 'can', permissions: ['oh.supply.read', 'oh.supply.write'] },
        { uid: 'cannot', permissions: [] },
        { uid: 'reader', permissions: ['oh.supply.read', 'oh.demand.write'] },
        { uid: 'admin', permissions: [], isDirectoryAdmin: true },
      ],
    });
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const result = await runner.run({}, NOW);
    expect(statuses(result)).toEqual({
      can: 'ran',
      cannot: 'no-office-hours-access',
      reader: 'no-office-hours-access',
      admin: 'ran',
    });
    expect(OfficeHoursEmailRunResponseSchema.parse(result)).toEqual(result);
    expect(sent.map((input) => input.memberUid)).toEqual(['can', 'admin']);
    expect(log).toHaveBeenCalledWith(
      'F4 run: 4 members checked, 2 eligible; excluded: no-office-hours-access=2; sent=2'
    );
    log.mockRestore();
  });

  it('sends nothing to a member whose access check fails, and goes on', async () => {
    const { runner, accessControl, sent } = setup({ viewers: { a: 2, b: 2 } });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    accessControl.hasPermission.mockRejectedValueOnce(new Error('db down'));
    expect(statuses(await runner.run({}, NOW))).toEqual({ a: 'no-office-hours-access', b: 'ran' });
    expect(sent.map((input) => input.memberUid)).toEqual(['b']);
    expect(warn).toHaveBeenCalledWith('F4 access check for member a failed: db down');
    warn.mockRestore();
  });

  it('sends kind office-hours, no profile prompt and no came-back check, about no team', async () => {
    const { runner, sent } = setup({ viewers: { maria: 5 }, members: [{ uid: 'maria', name: 'Maria Lopez' }] });
    await runner.run({}, NOW);
    expect(sent[0]).toEqual(
      expect.objectContaining({
        memberUid: 'maria',
        kind: 'office-hours',
        notSeenSince: null,
        profilePrompt: false,
        subject: 'Let members book 30 minutes with you',
        preheader: '5 members viewed your profile this month.',
        trackProperties: { viewerCount: 5 },
      })
    );
    expect(sent[0].teamUid ?? null).toBeNull();
  });

  it('reads M1’s viewers of every profile, or only ACTIVATION_F4_MEMBER_UIDS in the cron', async () => {
    const all = setup({ viewers: { a: 2, b: 2 } });
    await all.runner.run({}, NOW);
    expect(all.memberViewers.viewerRows).toHaveBeenCalledWith(null, NOW);
    expect(all.memberViewers.outsideRows).not.toHaveBeenCalled();

    process.env.ACTIVATION_F4_MEMBER_UIDS = ' a , ';
    const some = setup({ viewers: { a: 2, b: 2 } });
    await some.runner.run({}, NOW);
    expect(some.memberViewers.viewerRows).toHaveBeenCalledWith(['a'], NOW);
    expect(some.sent.map((input) => input.memberUid)).toEqual(['a']);

    // The service route's members win over the env scope, each once.
    const asked = setup({ viewers: { a: 2, b: 2 } });
    const result = await asked.runner.run({ memberUids: ['b', 'b', 'nobody'] }, NOW);
    expect(statuses(result)).toEqual({ b: 'ran', nobody: 'unknown-member' });
    expect(result.members).toHaveLength(2);
  });

  it('reports skips and failures per member and goes on', async () => {
    const { runner } = setup({
      viewers: { a: 2, b: 2, c: 2 },
      results: { a: { status: 'skipped', reason: 'cap' }, b: new Error('SES down') },
    });
    const result = await runner.run({}, NOW);
    expect(result.members.map((m) => m.recipient)).toEqual([
      { status: 'skipped', reason: 'cap' },
      { status: 'failed', reason: 'error' },
      { status: 'sent' },
    ]);
  });

  it('renderOnly sends nothing and renders every known member, with the real reason in status', async () => {
    const { runner, sent } = setup({
      viewers: { maria: 5, one: 1 },
      members: [
        { uid: 'maria', name: 'Maria Lopez' },
        { uid: 'one', name: 'Ona' },
      ],
    });
    const result = await runner.run({ memberUids: ['maria', 'one', 'nobody'], renderOnly: true }, NOW);
    expect(sent).toEqual([]);
    expect(result.mode).toBe('render');
    const [maria, one, nobody] = result.members;
    expect(maria).toEqual(expect.objectContaining({ status: 'ran', recipient: { status: 'rendered' } }));
    expect(maria.email?.html).toContain('Hi Maria,');
    expect(maria.email?.html).toContain('>Unsubscribe</a>');
    expect(maria.email?.text).toContain('Cheers,\nThe LabOS Team');
    expect(one.status).toBe('too-few-viewers');
    expect(one.email?.preheader).toBe('1 member viewed your profile this month.');
    expect(nobody).toEqual(expect.objectContaining({ status: 'unknown-member', recipient: null }));
    expect(nobody.email).toBeUndefined();
  });

  describe('through the real ActivationEmailService', () => {
    type Send = { kind: string; sentAt: Date };

    /** The runner with the real send rules over one member's earlier sends. */
    function real(
      sends: Send[],
      activity: { lastSeenAt: Date | null; profileUpdatedAt: Date | null } | null = null,
      activationEmailsEnabled = true
    ) {
      const base = setup({ viewers: { maria: 2 } });
      type Where = { kind?: string; sentAt?: { gte?: Date; gt?: Date }; OR?: Where[] };
      const matches = (send: Send, where: Where): boolean =>
        (!where.kind || send.kind === where.kind) &&
        (!where.sentAt?.gte || send.sentAt >= where.sentAt.gte) &&
        (!where.sentAt?.gt || send.sentAt > where.sentAt.gt) &&
        (!where.OR || where.OR.some((branch) => matches(send, branch)));
      const prisma = {
        member: {
          findUnique: jest.fn(async () => ({
            email: 'maria@example.com',
            hasInactiveEmail: false,
            deletedAt: null,
            activity,
            notificationSetting: { activationEmailsEnabled },
          })),
        },
        activationEmailSend: {
          findFirst: jest.fn(async ({ where }: { where: Where }) => sends.find((send) => matches(send, where)) ?? null),
        },
      };
      const aws = { isEmailServiceEnabled: () => true, sendHtmlEmail: jest.fn() };
      const service = new ActivationEmailService(prisma as never, aws as never, { trackEvent: jest.fn() } as never);
      const runner = new OfficeHoursEmailRunner(
        base.prisma as never,
        base.memberViewers as never,
        service,
        aws as never,
        base.accessControl as never
      );
      return { aws, recipient: async () => (await runner.run({}, NOW)).members[0].recipient };
    }

    beforeEach(() => {
      // A dry run applies every rule and sends nothing.
      delete process.env.ACTIVATION_EMAIL_DRY_RUN;
      // The send checks its windows against the clock, not the run's `now`.
      jest.useFakeTimers('modern').setSystemTime(NOW);
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('is a dry run by default', async () => {
      const { aws, recipient } = real([]);
      await expect(recipient()).resolves.toEqual({ status: 'dry-run' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('skips with cap for 30 UTC dates after the last F4', async () => {
      const cap = { status: 'skipped', reason: 'cap' };
      await expect(real([{ kind: 'office-hours', sentAt: daysAgo(29) }]).recipient()).resolves.toEqual(cap);
      // 30 UTC dates later, a minute short of 30 x 24 h.
      const sentAt = new Date(daysAgo(30).getTime() + 60 * 1000);
      await expect(real([{ kind: 'office-hours', sentAt }]).recipient()).resolves.toEqual({ status: 'dry-run' });
    });

    it('skips with cap within 7 days of another activation email, and only then', async () => {
      const m1 = (days: number) => [{ kind: 'member-viewers', sentAt: daysAgo(days) }];
      await expect(real(m1(1)).recipient()).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(real(m1(6)).recipient()).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(real(m1(8)).recipient()).resolves.toEqual({ status: 'dry-run' });
    });

    it('goes to a lead who edited their bio 60 days ago', async () => {
      const updated = { lastSeenAt: null, profileUpdatedAt: daysAgo(60) };
      await expect(real([], updated).recipient()).resolves.toEqual({ status: 'dry-run' });
    });

    it('goes to a member seen today, and never after an opt-out', async () => {
      const seen = { lastSeenAt: NOW, profileUpdatedAt: null };
      await expect(real([], seen).recipient()).resolves.toEqual({ status: 'dry-run' });
      await expect(real([], seen, false).recipient()).resolves.toEqual({ status: 'skipped', reason: 'opted-out' });
    });
  });
});
