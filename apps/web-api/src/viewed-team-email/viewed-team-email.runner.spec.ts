import { ViewedTeamEmailRunResponseSchema } from 'libs/contracts/src/schema/viewed-team-email';
import {
  ActivationEmailService,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { PL_INFRA_POLICY_ASSIGNMENT_WHERE, portfolioTeamRoleWhere } from '../intro-requests/intro-requester-where';
import { ViewedTeamEmailRunner } from './viewed-team-email.runner';
import type { ViewedTeamRow } from './viewed-team-email.service';

const NOW = new Date('2026-12-17T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type FakeMember = {
  uid: string;
  name?: string;
  deletedAt?: Date | null;
  accessLevel?: string | null;
  /** `memberApproval.state`; null: no approval row. Default APPROVED. */
  approval?: string | null;
  /** A current role on a PL Portfolio team. Default true. */
  portfolio?: boolean;
  plInfra?: boolean;
};

type FakeTeam = { uid: string; name: string; shortDescription?: string | null; logoUrl?: string | null };

const view = (memberUid: string, teamUid: string, over: Partial<ViewedTeamRow> = {}): ViewedTeamRow => ({
  memberUid,
  teamUid,
  teamName: `Team ${teamUid}`,
  viewDays: 2,
  lastViewedAt: daysAgo(10),
  viewedRecently: false,
  requestedIntro: false,
  teamMember: false,
  alreadySent: false,
  ...over,
});

function setup(opts: {
  views: ViewedTeamRow[];
  /** Members that differ from the default: live, approved, on a portfolio team, not PL Infra. */
  members?: FakeMember[];
  missing?: string[];
  teams?: FakeTeam[];
  results?: Record<string, ActivationEmailResult | Error>;
}) {
  const members = new Map(opts.members?.map((m) => [m.uid, m]));
  const teams = new Map(opts.teams?.map((t) => [t.uid, t]));
  const views = {
    viewRows: jest.fn(async (scope: string[] | null, _now: Date) =>
      opts.views.filter((v) => !scope || scope.includes(v.memberUid))
    ),
  };
  const prisma = {
    member: {
      findMany: jest.fn(async ({ where, select }) => {
        // The intro sender rule is the intro service's own; a changed rule must change this fake too.
        expect(select.teamMemberRoles).toEqual({ where: portfolioTeamRoleWhere(NOW), select: { teamUid: true } });
        expect(select.policyAssignmentsV2).toEqual({ where: PL_INFRA_POLICY_ASSIGNMENT_WHERE, select: { uid: true } });
        return (where.uid.in as string[])
          .filter((uid) => !opts.missing?.includes(uid))
          .map((uid) => members.get(uid) ?? { uid })
          .map((m) => ({
            uid: m.uid,
            name: m.name ?? `Name ${m.uid}`,
            deletedAt: m.deletedAt ?? null,
            accessLevel: m.accessLevel ?? null,
            memberApproval: m.approval === null ? null : { state: m.approval ?? 'APPROVED' },
            teamMemberRoles: m.portfolio === false ? [] : [{ teamUid: 'portfolio-team' }],
            policyAssignmentsV2: m.plInfra ? [{ uid: 'pa-1' }] : [],
          }));
      }),
      findUnique: jest.fn(async ({ where }) => ({ email: `${where.uid}@example.com` })),
    },
    team: {
      findMany: jest.fn(async ({ where }) =>
        (where.uid.in as string[]).flatMap((uid) => {
          const team = teams.get(uid) ?? { uid, name: `Team ${uid}` };
          return [
            {
              uid: team.uid,
              name: team.name,
              shortDescription: team.shortDescription ?? null,
              logo: team.logoUrl ? { url: team.logoUrl } : null,
            },
          ];
        })
      ),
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
  const make = (service: unknown) =>
    new ViewedTeamEmailRunner(prisma as never, views as never, service as never, aws as never);
  return { runner: make(activationEmails), make, views, prisma, activationEmails, sent };
}

type Result = Awaited<ReturnType<ViewedTeamEmailRunner['run']>>;
const statuses = (result: Result) =>
  result.members.map((m) => [m.memberUid, m.view?.teamUid ?? null, m.status] as const);

describe('ViewedTeamEmailRunner (LAB-3625)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    delete process.env.ACTIVATION_T2_MEMBER_UIDS;
    delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('AC1: mails a member who viewed a team on 2 days about that team, through the shared send', async () => {
    const { runner, sent, views } = setup({
      views: [view('alex', 'acme', { teamName: 'Acme', viewDays: 2, lastViewedAt: new Date('2026-12-05T10:00:00Z') })],
      members: [{ uid: 'alex', name: 'Alex Kim' }],
      teams: [{ uid: 'acme', name: 'Acme', shortDescription: 'Verifiable compute', logoUrl: 'https://img/acme.png' }],
    });
    const result = await runner.run({}, NOW);
    expect(views.viewRows).toHaveBeenCalledWith(null, NOW);
    expect(ViewedTeamEmailRunResponseSchema.parse(result)).toEqual(result);
    expect(result).toEqual({
      mode: 'send',
      members: [
        {
          memberUid: 'alex',
          memberName: 'Alex Kim',
          status: 'ran',
          view: { teamUid: 'acme', teamName: 'Acme', viewDays: 2, lastViewedAt: '2026-12-05T10:00:00.000Z' },
          recipient: { status: 'sent' },
        },
      ],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(
      expect.objectContaining({
        memberUid: 'alex',
        kind: 'viewed-team',
        teamUid: 'acme',
        notSeenSince: null,
        profilePrompt: false,
        subject: 'Want an intro to Acme?',
        preheader: 'We can help you get in touch with them.',
        trackProperties: { viewDays: 2 },
      })
    );
    const text = sent[0].text('https://stop');
    expect(text).toContain('Hi Alex,');
    expect(text).toContain('\nAcme\nVerifiable compute\n');
    expect(sent[0].html('https://stop')).toContain('src="https://img/acme.png"');
  });

  it('gives the first failing check for each viewer and team, and sends only the ones that pass', async () => {
    const { runner, sent } = setup({
      views: [
        view('gone', 't'),
        view('deleted', 't'),
        view('rejected-old', 't'),
        view('rejected-new', 't'),
        view('pending', 't'),
        view('no-approval', 't'),
        view('infra', 't'),
        view('outside', 't'),
        view('member', 't', { teamMember: true, requestedIntro: true }),
        view('asked', 't', { requestedIntro: true, viewedRecently: true }),
        view('recent', 't', { viewedRecently: true, alreadySent: true }),
        view('mailed', 't', { alreadySent: true }),
        view('verified', 't'),
      ],
      missing: ['gone'],
      members: [
        { uid: 'deleted', deletedAt: daysAgo(1) },
        { uid: 'rejected-old', accessLevel: 'Rejected' },
        { uid: 'rejected-new', approval: 'REJECTED' },
        { uid: 'pending', approval: 'PENDING' },
        { uid: 'no-approval', approval: null },
        // PL Infra is checked first: such a member can request intros, but gets no T2.
        { uid: 'infra', plInfra: true },
        { uid: 'outside', portfolio: false },
        { uid: 'verified', approval: 'VERIFIED' },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(statuses(result)).toEqual([
      ['gone', 't', 'unknown-member'],
      ['deleted', 't', 'unknown-member'],
      ['rejected-old', 't', 'rejected'],
      ['rejected-new', 't', 'rejected'],
      ['pending', 't', 'not-approved'],
      ['no-approval', 't', 'not-approved'],
      ['infra', 't', 'pl-infra'],
      ['outside', 't', 'cannot-request-intro'],
      ['member', 't', 'team-member'],
      ['asked', 't', 'requested-intro'],
      ['recent', 't', 'viewed-recently'],
      ['mailed', 't', 'already-sent'],
      ['verified', 't', 'ran'],
    ]);
    expect(sent.map((input) => input.memberUid)).toEqual(['verified']);
    expect(result.members.filter((m) => m.status !== 'ran').every((m) => m.recipient === null)).toBe(true);
  });

  it('sends one T2 per viewer and run: the most view days, then the latest view, then the team uid', async () => {
    const { runner, sent } = setup({
      views: [
        view('a', 'recent', { viewDays: 2, lastViewedAt: daysAgo(8) }),
        view('a', 'most', { viewDays: 3, lastViewedAt: daysAgo(20) }),
        view('a', 'older', { viewDays: 2, lastViewedAt: daysAgo(15) }),
        view('b', 'tie-b', { lastViewedAt: daysAgo(9) }),
        view('b', 'tie-a', { lastViewedAt: daysAgo(9) }),
      ],
    });
    const result = await runner.run({}, NOW);
    expect(statuses(result)).toEqual([
      ['a', 'most', 'ran'],
      ['a', 'recent', 'not-picked'],
      ['a', 'older', 'not-picked'],
      ['b', 'tie-a', 'ran'],
      ['b', 'tie-b', 'not-picked'],
    ]);
    expect(sent.map((input) => [input.memberUid, input.teamUid])).toEqual([
      ['a', 'most'],
      ['b', 'tie-a'],
    ]);
  });

  it('picks the next team when the first one is excluded', async () => {
    const { runner, sent } = setup({
      views: [
        view('a', 'top', { viewDays: 5, alreadySent: true }),
        view('a', 'next', { viewDays: 3 }),
        view('a', 'last', { viewDays: 2 }),
      ],
    });
    expect(statuses(await runner.run({}, NOW))).toEqual([
      ['a', 'top', 'already-sent'],
      ['a', 'next', 'ran'],
      ['a', 'last', 'not-picked'],
    ]);
    expect(sent.map((input) => input.teamUid)).toEqual(['next']);
  });

  it('reports a requested viewer with no views, and runs only the requested viewers, ignoring the env list', async () => {
    process.env.ACTIVATION_T2_MEMBER_UIDS = 'other';
    const { runner, views, sent } = setup({ views: [view('alex', 'acme'), view('other', 'acme')] });
    const result = await runner.run({ memberUids: ['alex', 'nobody', 'alex'] }, NOW);
    expect(views.viewRows).toHaveBeenCalledWith(['alex', 'nobody'], NOW);
    expect(statuses(result)).toEqual([
      ['alex', 'acme', 'ran'],
      ['nobody', null, 'no-view'],
    ]);
    expect(sent.map((input) => input.memberUid)).toEqual(['alex']);
  });

  it('limits the cron to ACTIVATION_T2_MEMBER_UIDS when it is set', async () => {
    process.env.ACTIVATION_T2_MEMBER_UIDS = ' alex , bo ';
    const { runner, views } = setup({ views: [] });
    await runner.run({}, NOW);
    expect(views.viewRows).toHaveBeenCalledWith(['alex', 'bo'], NOW);
  });

  it('renders every pair without sending, also one that would not get T2', async () => {
    const { runner, activationEmails } = setup({
      views: [
        view('alex', 'acme', { teamName: 'Acme' }),
        view('alex', 'beta', { teamName: 'Beta', alreadySent: true }),
      ],
      members: [{ uid: 'alex', name: 'Alex Kim' }],
      teams: [
        { uid: 'acme', name: 'Acme' },
        { uid: 'beta', name: 'Beta' },
      ],
    });
    const result = await runner.run({ renderOnly: true }, NOW);
    expect(activationEmails.send).not.toHaveBeenCalled();
    expect(result.mode).toBe('render');
    expect(ViewedTeamEmailRunResponseSchema.parse(result)).toEqual(result);
    expect(result.members.map((m) => [m.status, m.recipient, m.email?.subject])).toEqual([
      ['ran', { status: 'rendered' }, 'Want an intro to Acme?'],
      ['already-sent', { status: 'rendered' }, 'Want an intro to Beta?'],
    ]);
    const email = result.members[0].email;
    expect(email?.text).toContain('Cheers,\nThe LabOS Team');
    expect(email?.text).toContain('/settings/email/stop?token=preview&');
    expect(email?.html).toContain('Request an intro');
  });

  it('reports the send result, a skip reason and a thrown send', async () => {
    const { runner } = setup({
      views: [view('a', 't'), view('b', 't'), view('c', 't')],
      results: { b: { status: 'skipped', reason: 'cap' }, c: new Error('SES down') },
    });
    const result = await runner.run({}, NOW);
    expect(result.members.map((m) => [m.memberUid, m.recipient])).toEqual([
      ['a', { status: 'sent' }],
      ['b', { status: 'skipped', reason: 'cap' }],
      ['c', { status: 'failed', reason: 'error' }],
    ]);
  });

  it('is a dry run unless ACTIVATION_EMAIL_DRY_RUN is false', async () => {
    delete process.env.ACTIVATION_EMAIL_DRY_RUN;
    const { runner } = setup({ views: [] });
    expect((await runner.run({}, NOW)).mode).toBe('dry-run');
  });

  describe('with the real shared send (LAB-3506 rules)', () => {
    type Send = { uid: string; memberUid: string; kind: string; teamUid: string | null; sentAt: Date };

    /** Just enough Prisma for `ActivationEmailService` with real `where` matching on the send rows. */
    function shared(sends: Send[]) {
      const matches = (send: Send, where: Record<string, unknown>): boolean =>
        Object.entries(where).every(([key, value]) => {
          if (value === undefined) return true;
          if (key === 'OR') return (value as Record<string, unknown>[]).some((branch) => matches(send, branch));
          if (key === 'sentAt') {
            const range = value as { gt?: Date; gte?: Date };
            return (
              (!range.gt || send.sentAt.getTime() > range.gt.getTime()) &&
              (!range.gte || send.sentAt.getTime() >= range.gte.getTime())
            );
          }
          return send[key as keyof Send] === value;
        });
      const activationEmailSend = {
        findFirst: jest.fn(async ({ where }) => sends.find((send) => matches(send, where)) ?? null),
        create: jest.fn(async ({ data }) => {
          sends.push({ uid: `s${sends.length}`, ...data });
          return { uid: `s${sends.length}` };
        }),
        deleteMany: jest.fn(),
      };
      const prisma = {
        member: {
          findUnique: jest.fn(async ({ where }) => ({
            email: `${where.uid}@example.com`,
            hasInactiveEmail: false,
            deletedAt: null,
            activity: null,
            notificationSetting: null,
          })),
        },
        teamActivity: { findUnique: jest.fn(async () => null) },
        activationEmailSend,
        $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({ activationEmailSend, $queryRaw: jest.fn(async () => []) })
        ),
      };
      const aws = { isEmailServiceEnabled: () => true, sendHtmlEmail: jest.fn(async () => ({})) };
      const analytics = { trackEvent: jest.fn(async () => undefined) };
      return { service: new ActivationEmailService(prisma as never, aws as never, analytics as never), aws };
    }

    beforeEach(() => {
      process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'secret';
      process.env.WEB_API_BASE_URL = 'https://api.example.com';
      // The runner calls `send` without `now`: pin the shared rules' clock to the run's.
      jest.useFakeTimers('modern').setSystemTime(NOW);
    });
    afterEach(() => jest.useRealTimers());

    it('AC3 and AC4: never twice about the same team, not within 7 days of any activation email, and at most one T2 or T3 in 30 UTC dates (LAB-3624)', async () => {
      const sends: Send[] = [
        { uid: 'old', memberUid: 'once', kind: 'viewed-team', teamUid: 'acme', sentAt: daysAgo(200) },
        { uid: 'm1', memberUid: 'busy', kind: 'member-viewers', teamUid: null, sentAt: daysAgo(1) },
        // A T2 about another team past the 30-date T2/T3 window does not block.
        { uid: 'other', memberUid: 'fresh', kind: 'viewed-team', teamUid: 'beta', sentAt: daysAgo(31) },
        // A T3 (about anyone) 14 days ago does: one T2 or T3 per 30 UTC dates.
        { uid: 't3', memberUid: 'recent', kind: 'viewed-member', teamUid: null, sentAt: daysAgo(14) },
      ];
      const { service, aws } = shared(sends);
      const { make } = setup({
        // The query did not flag `once` (for example a send recorded during the run): the shared rule still holds.
        views: [view('once', 'acme'), view('busy', 'acme'), view('fresh', 'acme'), view('recent', 'acme')],
      });
      const result = await make(service).run({}, NOW);
      expect(result.members.map((m) => [m.memberUid, m.status, m.recipient])).toEqual([
        ['once', 'ran', { status: 'skipped', reason: 'cap' }],
        ['busy', 'ran', { status: 'skipped', reason: 'cap' }],
        ['fresh', 'ran', { status: 'sent' }],
        ['recent', 'ran', { status: 'skipped', reason: 'cap' }],
      ]);
      expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
      expect(sends.filter((send) => send.sentAt.getTime() === NOW.getTime())).toEqual([
        expect.objectContaining({ memberUid: 'fresh', kind: 'viewed-team', teamUid: 'acme', sentAt: NOW }),
      ]);
    });
  });
});
