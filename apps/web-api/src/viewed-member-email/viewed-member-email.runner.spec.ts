import { Logger } from '@nestjs/common';
import { ViewedMemberEmailRunResponseSchema } from 'libs/contracts/src/schema/viewed-member-email';
import {
  ActivationEmailService,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { ViewedMemberEmailRunner } from './viewed-member-email.runner';
import type { ViewedMemberRow } from './viewed-member-email.service';

const NOW = new Date('2026-12-12T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type FakeMember = {
  uid: string;
  name?: string;
  deletedAt?: Date | null;
  accessLevel?: string | null;
  /** `memberApproval.state`; null: no approval row. Default APPROVED. */
  approval?: string | null;
  /** Default `https://cal.com/<uid>`; null or blank: no Office Hours. */
  officeHours?: string | null;
  location?: { city: string | null; country: string } | null;
  /** Effective permissions. Default: `oh.demand.read`. */
  permissions?: string[];
};

const view = (memberUid: string, viewedMemberUid: string, over: Partial<ViewedMemberRow> = {}): ViewedMemberRow => ({
  memberUid,
  viewedMemberUid,
  teamUid: 'lattice',
  teamName: 'Lattice Compute',
  teamRole: 'CEO',
  day: '2026-11-10',
  lastViewedAt: daysAgo(32),
  viewedAgain: false,
  requestedOfficeHours: false,
  requestedIntro: false,
  sameTeam: false,
  alreadySent: false,
  ...over,
});

function setup(opts: {
  views: ViewedMemberRow[];
  /** Members that differ from the default: live, approved, with Office Hours, allowed to book. */
  members?: FakeMember[];
  missing?: string[];
  results?: Record<string, ActivationEmailResult | Error>;
}) {
  const members = new Map(opts.members?.map((m) => [m.uid, m]));
  const find = (uid: string): FakeMember | null => (opts.missing?.includes(uid) ? null : members.get(uid) ?? { uid });
  const views = {
    viewRows: jest.fn(async (scope: string[] | null) =>
      opts.views.filter((v) => !scope || scope.includes(v.memberUid))
    ),
  };
  const prisma = {
    member: {
      findMany: jest.fn(async ({ where }) => {
        const { uid, ...rest } = where;
        const forViewed = 'AND' in rest;
        // The viewed members' filter is the directory's own; a changed filter must change this fake too.
        expect(rest).toEqual(forViewed ? { deletedAt: null, AND: [directoryVisibleMemberWhere()] } : {});
        return (uid.in as string[])
          .map(find)
          .filter((m): m is FakeMember => m !== null)
          .filter((m) => !forViewed || (!m.deletedAt && (m.approval ?? 'APPROVED') === 'APPROVED'))
          .map((m) => ({
            uid: m.uid,
            name: m.name ?? `Name ${m.uid}`,
            deletedAt: m.deletedAt ?? null,
            accessLevel: m.accessLevel ?? null,
            memberApproval: m.approval === null ? null : { state: m.approval ?? 'APPROVED' },
            officeHours: m.officeHours === undefined ? `https://cal.com/${m.uid}` : m.officeHours,
            image: null,
            location: m.location ?? null,
          }));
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
      allowed: (members.get(uid)?.permissions ?? ['oh.demand.read']).includes(code),
    })),
  };
  const make = (service: unknown) =>
    new ViewedMemberEmailRunner(
      prisma as never,
      views as never,
      service as never,
      aws as never,
      accessControl as never
    );
  return { runner: make(activationEmails), make, views, accessControl, sent };
}

type Result = Awaited<ReturnType<ViewedMemberEmailRunner['run']>>;
const statuses = (result: Result) =>
  result.members.map((m) => [m.memberUid, m.view?.memberUid ?? null, m.status] as const);

describe('ViewedMemberEmailRunner (LAB-3626)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    delete process.env.ACTIVATION_T3_MEMBER_UIDS;
    delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('mails the viewer about the viewed member, and never the viewed member', async () => {
    const { runner, sent } = setup({
      views: [view('alex', 'maya')],
      members: [
        { uid: 'alex', name: 'Alex Kim' },
        {
          uid: 'maya',
          name: 'Maya Okonkwo',
          officeHours: 'https://cal.com/maya',
          location: { city: 'Berlin', country: 'Germany' },
        },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(ViewedMemberEmailRunResponseSchema.parse(result)).toEqual(result);
    expect(result).toEqual({
      mode: 'send',
      members: [
        {
          memberUid: 'alex',
          memberName: 'Alex Kim',
          status: 'ran',
          view: {
            memberUid: 'maya',
            memberName: 'Maya Okonkwo',
            teamUid: 'lattice',
            teamName: 'Lattice Compute',
            day: '2026-11-10',
          },
          action: 'book-office-hours',
          recipient: { status: 'sent' },
        },
      ],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(
      expect.objectContaining({
        memberUid: 'alex',
        aboutMemberUid: 'maya',
        kind: 'viewed-member',
        notSeenSince: null,
        profilePrompt: false,
        subject: 'Still want to connect with Maya Okonkwo?',
        trackProperties: { viewedMemberUid: 'maya', action: 'book-office-hours' },
      })
    );
    const text = sent[0].text('https://stop');
    expect(text).toContain('Hi Alex,');
    expect(text).toContain('CEO · Lattice Compute\nHolds office hours · Berlin, Germany');
  });

  it('mails only when the member has Office Hours and the viewer can book them', async () => {
    const { runner, sent } = setup({
      views: [view('a', 'has'), view('b', 'blank'), view('c', 'none'), view('barred', 'has')],
      members: [
        { uid: 'blank', officeHours: ' ' },
        { uid: 'none', officeHours: null },
        { uid: 'barred', permissions: ['oh.demand.write', 'oh.supply.read'] },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(ViewedMemberEmailRunResponseSchema.parse(result)).toEqual(result);
    expect(result.members.map((m) => [m.memberUid, m.status, m.action, m.recipient])).toEqual([
      ['a', 'ran', 'book-office-hours', { status: 'sent' }],
      ['b', 'no-office-hours', null, null],
      ['c', 'no-office-hours', null, null],
      ['barred', 'cannot-book', null, null],
    ]);
    expect(sent.map((input) => input.memberUid)).toEqual(['a']);
    expect(sent[0].html('')).toContain('Book office hours');
  });

  it('counts a failed access check as cannot-book, and logs it', async () => {
    const { runner, accessControl, sent } = setup({ views: [view('a', 'has')] });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    accessControl.hasPermission.mockRejectedValueOnce(new Error('db down'));
    const [entry] = (await runner.run({}, NOW)).members;
    expect(entry).toEqual(expect.objectContaining({ status: 'cannot-book', action: null, recipient: null }));
    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledWith('T3 access check for member a failed, counted as cannot-book: db down');
    warn.mockRestore();
  });

  it('mails about the next member viewed when the last one has no Office Hours', async () => {
    const { runner, sent } = setup({
      views: [
        view('a', 'older', { lastViewedAt: daysAgo(34) }),
        view('a', 'latest', { lastViewedAt: daysAgo(30) }),
        view('a', 'oldest', { lastViewedAt: daysAgo(36) }),
        view('a', 'bare', { lastViewedAt: daysAgo(35) }),
        view('b', 'latest'),
      ],
      members: [
        { uid: 'latest', officeHours: null },
        { uid: 'bare', officeHours: null },
      ],
    });
    // The Office Hours checks come before `not-picked`: after the pick, `bare` still says why it would not get T3.
    expect(statuses(await runner.run({}, NOW))).toEqual([
      ['a', 'latest', 'no-office-hours'],
      ['a', 'older', 'ran'],
      ['a', 'bare', 'no-office-hours'],
      ['a', 'oldest', 'not-picked'],
      ['b', 'latest', 'no-office-hours'],
    ]);
    expect(sent.map((input) => [input.memberUid, input.aboutMemberUid])).toEqual([['a', 'older']]);
  });

  it('looks up the permission once per viewer and run, and only for a viewer who gets that far', async () => {
    const { runner, accessControl, sent } = setup({
      views: [
        view('a', 'x', { lastViewedAt: daysAgo(30) }),
        view('a', 'y', { lastViewedAt: daysAgo(31) }),
        view('a', 'z', { lastViewedAt: daysAgo(32) }),
        view('barred', 'x', { lastViewedAt: daysAgo(30) }),
        view('barred', 'y', { lastViewedAt: daysAgo(31) }),
        view('mailed', 'x', { alreadySent: true }),
        view('late', 'none'),
        view('pending', 'x'),
      ],
      members: [
        { uid: 'barred', permissions: [] },
        { uid: 'none', officeHours: null },
        { uid: 'pending', approval: 'PENDING' },
      ],
    });
    expect(statuses(await runner.run({}, NOW))).toEqual([
      ['a', 'x', 'ran'],
      ['a', 'y', 'not-picked'],
      ['a', 'z', 'not-picked'],
      ['barred', 'x', 'cannot-book'],
      ['barred', 'y', 'cannot-book'],
      ['mailed', 'x', 'already-sent'],
      ['late', 'none', 'no-office-hours'],
      ['pending', 'x', 'not-approved'],
    ]);
    expect(accessControl.hasPermission.mock.calls).toEqual([
      ['a', 'oh.demand.read'],
      ['barred', 'oh.demand.read'],
    ]);
    expect(sent.map((input) => input.memberUid)).toEqual(['a']);
  });

  it('mails only live, approved viewers', async () => {
    const { runner, sent } = setup({
      views: ['gone', 'nobody', 'level', 'rejected', 'pending', 'norow', 'verified'].map((uid) => view(uid, 'maya')),
      missing: ['nobody'],
      members: [
        { uid: 'gone', deletedAt: daysAgo(1) },
        { uid: 'level', accessLevel: 'Rejected' },
        { uid: 'rejected', approval: 'REJECTED' },
        { uid: 'pending', approval: 'PENDING' },
        { uid: 'norow', approval: null },
        { uid: 'verified', approval: 'VERIFIED' },
      ],
    });
    expect(statuses(await runner.run({}, NOW)).map(([uid, , status]) => [uid, status])).toEqual([
      ['gone', 'unknown-member'],
      ['nobody', 'unknown-member'],
      ['level', 'rejected'],
      ['rejected', 'rejected'],
      ['pending', 'not-approved'],
      ['norow', 'not-approved'],
      ['verified', 'ran'],
    ]);
    expect(sent.map((input) => input.memberUid)).toEqual(['verified']);
  });

  it('skips each excluded view and counts the reasons in the log', async () => {
    const { runner, sent } = setup({
      views: [
        view('a', 'teammate', { sameTeam: true }),
        view('b', 'again', { viewedAgain: true }),
        view('c', 'booked', { requestedOfficeHours: true }),
        view('h', 'introduced', { requestedIntro: true }),
        view('d', 'mailed', { alreadySent: true }),
        view('e', 'gone'),
        view('f', 'level'),
        view('i', 'no-oh'),
        view('j', 'ok'),
        view('g', 'ok'),
      ],
      members: [
        { uid: 'gone', deletedAt: daysAgo(1) },
        { uid: 'level', accessLevel: 'Rejected' },
        { uid: 'no-oh', officeHours: null },
        { uid: 'j', permissions: [] },
      ],
    });
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    expect(statuses(await runner.run({}, NOW))).toEqual([
      ['a', 'teammate', 'same-team'],
      ['b', 'again', 'viewed-again'],
      ['c', 'booked', 'requested-office-hours'],
      ['h', 'introduced', 'requested-intro'],
      ['d', 'mailed', 'already-sent'],
      ['e', 'gone', 'viewed-member-hidden'],
      ['f', 'level', 'viewed-member-hidden'],
      ['i', 'no-oh', 'no-office-hours'],
      ['j', 'ok', 'cannot-book'],
      ['g', 'ok', 'ran'],
    ]);
    expect(sent.map((input) => input.memberUid)).toEqual(['g']);
    expect(log).toHaveBeenCalledWith(
      'T3 run: 10 views checked, 1 eligible; excluded: same-team=1, viewed-again=1, requested-office-hours=1, ' +
        'requested-intro=1, already-sent=1, viewed-member-hidden=2, no-office-hours=1, cannot-book=1; sent=1'
    );
    log.mockRestore();
  });

  it('sends one email per viewer, about the eligible member they viewed last', async () => {
    const { runner, sent } = setup({
      views: [
        view('a', 'old', { lastViewedAt: daysAgo(36) }),
        view('a', 'newest', { lastViewedAt: daysAgo(30), viewedAgain: true }),
        view('a', 'newer', { lastViewedAt: daysAgo(31) }),
        view('b', 'old'),
      ],
    });
    expect(statuses(await runner.run({}, NOW))).toEqual([
      ['a', 'newest', 'viewed-again'],
      ['a', 'newer', 'ran'],
      ['a', 'old', 'not-picked'],
      ['b', 'old', 'ran'],
    ]);
    expect(sent.map((input) => [input.memberUid, input.aboutMemberUid])).toEqual([
      ['a', 'newer'],
      ['b', 'old'],
    ]);
  });

  it('reads every viewer, or only ACTIVATION_T3_MEMBER_UIDS in the cron; the service route’s members win', async () => {
    const views = [view('a', 'maya'), view('b', 'maya')];
    const all = setup({ views });
    await all.runner.run({}, NOW);
    expect(all.views.viewRows).toHaveBeenCalledWith(null, NOW);

    process.env.ACTIVATION_T3_MEMBER_UIDS = ' a , ';
    const some = setup({ views });
    await some.runner.run({}, NOW);
    expect(some.views.viewRows).toHaveBeenCalledWith(['a'], NOW);
    expect(some.sent.map((input) => input.memberUid)).toEqual(['a']);

    const asked = setup({ views, missing: ['nobody'] });
    const result = await asked.runner.run({ memberUids: ['b', 'b', 'idle', 'nobody'] }, NOW);
    expect(asked.views.viewRows).toHaveBeenCalledWith(['b', 'idle', 'nobody'], NOW);
    expect(statuses(result)).toEqual([
      ['b', 'maya', 'ran'],
      ['idle', null, 'no-view'],
      ['nobody', null, 'unknown-member'],
    ]);
    expect(ViewedMemberEmailRunResponseSchema.parse(result)).toEqual(result);
  });

  it('reports skips and failures per member and goes on', async () => {
    const { runner } = setup({
      views: [view('a', 'maya'), view('b', 'maya'), view('c', 'maya')],
      results: { a: { status: 'skipped', reason: 'cap' }, b: new Error('SES down') },
    });
    const result = await runner.run({}, NOW);
    expect(result.members.map((m) => m.recipient)).toEqual([
      { status: 'skipped', reason: 'cap' },
      { status: 'failed', reason: 'error' },
      { status: 'sent' },
    ]);
  });

  it('renderOnly sends nothing and renders every known pair with bookable Office Hours, with the real reason in status', async () => {
    const { runner, sent } = setup({
      views: [
        view('alex', 'maya'),
        view('alex', 'sam', { sameTeam: true, lastViewedAt: daysAgo(30) }),
        view('alex', 'nooh', { lastViewedAt: daysAgo(29) }),
        view('alex', 'mate', { sameTeam: true, lastViewedAt: daysAgo(28) }),
        view('barred', 'maya'),
      ],
      members: [
        { uid: 'alex', name: 'Alex Kim' },
        { uid: 'nooh', officeHours: '' },
        { uid: 'mate', officeHours: null },
        { uid: 'barred', permissions: [] },
      ],
    });
    const result = await runner.run({ memberUids: ['alex', 'idle', 'barred'], renderOnly: true }, NOW);
    expect(sent).toEqual([]);
    expect(result.mode).toBe('render');
    expect(ViewedMemberEmailRunResponseSchema.parse(result)).toEqual(result);
    expect(statuses(result)).toEqual([
      ['alex', 'mate', 'same-team'],
      ['alex', 'nooh', 'no-office-hours'],
      ['alex', 'sam', 'same-team'],
      ['alex', 'maya', 'ran'],
      ['idle', null, 'no-view'],
      ['barred', 'maya', 'cannot-book'],
    ]);
    const [mate, nooh, sam, maya, idle, barred] = result.members;
    for (const entry of [sam, maya]) {
      expect(entry.recipient).toEqual({ status: 'rendered' });
      expect(entry.action).toBe('book-office-hours');
      expect(entry.email?.html).toContain('Hi Alex,');
      expect(entry.email?.html).toContain('Book office hours');
      expect(entry.email?.html).toContain('>Unsubscribe</a>');
    }
    // No Office Hours to book (whatever the status) or a viewer who cannot book: no email to show.
    for (const entry of [mate, nooh, idle, barred]) {
      expect(entry).toEqual(expect.objectContaining({ recipient: null, action: null }));
      expect(entry.email).toBeUndefined();
    }
  });

  describe('through the real ActivationEmailService', () => {
    type Send = { kind: string; sentAt: Date; aboutMemberUid?: string };
    type Where = { kind?: string; aboutMemberUid?: string; sentAt?: { gte?: Date }; OR?: Where[] };
    const matches = (send: Send, where: Where): boolean =>
      (!where.kind || send.kind === where.kind) &&
      (!where.aboutMemberUid || send.aboutMemberUid === where.aboutMemberUid) &&
      (!where.sentAt?.gte || send.sentAt >= where.sentAt.gte) &&
      (!where.OR || where.OR.some((branch) => matches(send, branch)));

    /** The runner with the real send rules over Alex's earlier sends. */
    function real(sends: Send[], activationEmailsEnabled = true) {
      const base = setup({ views: [view('alex', 'maya')] });
      const prisma = {
        member: {
          findUnique: jest.fn(async () => ({
            email: 'alex@example.com',
            hasInactiveEmail: false,
            deletedAt: null,
            // Seen today, profile updated yesterday: neither blocks T3.
            activity: { lastSeenAt: NOW, profileUpdatedAt: daysAgo(1) },
            notificationSetting: { activationEmailsEnabled },
          })),
        },
        activationEmailSend: {
          findFirst: jest.fn(async ({ where }: { where: Where }) => sends.find((send) => matches(send, where)) ?? null),
        },
      };
      const aws = { isEmailServiceEnabled: () => true, sendHtmlEmail: jest.fn() };
      const runner = base.make(
        new ActivationEmailService(prisma as never, aws as never, { trackEvent: jest.fn() } as never)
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

    it('is a dry run by default, also for a viewer seen today who edited their profile yesterday', async () => {
      const { aws, recipient } = real([]);
      await expect(recipient()).resolves.toEqual({ status: 'dry-run' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
    });

    it('skips with cap for ever after a T3 about the same member, not about another one', async () => {
      const t3 = (aboutMemberUid: string) => [{ kind: 'viewed-member', sentAt: daysAgo(400), aboutMemberUid }];
      await expect(real(t3('maya')).recipient()).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(real(t3('sam')).recipient()).resolves.toEqual({ status: 'dry-run' });
    });

    it('skips with cap within 7 dates of another activation email, and after an opt-out', async () => {
      const f4 = (days: number) => [{ kind: 'office-hours', sentAt: daysAgo(days) }];
      await expect(real(f4(6)).recipient()).resolves.toEqual({ status: 'skipped', reason: 'cap' });
      await expect(real(f4(7)).recipient()).resolves.toEqual({ status: 'dry-run' });
      await expect(real([], false).recipient()).resolves.toEqual({ status: 'skipped', reason: 'opted-out' });
    });
  });
});
