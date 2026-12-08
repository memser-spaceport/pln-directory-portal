import {
  ActivationEmailService,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { MemberViewersEmailRunner } from './member-viewers-email.runner';
import type { MemberViewerRow, MemberViewersMember, MemberViewersSummary } from './member-viewers.service';

const NOW = new Date('2026-12-30T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

type FakeMember = {
  uid: string;
  name: string;
  deletedAt?: Date | null;
  accessLevel?: string | null;
  /** The `memberApproval` state; default `APPROVED`, null for no approval row. */
  approval?: string | null;
  aspirant?: boolean;
};

function setup(opts: {
  viewers: Record<string, number>;
  /** Signed-out visitors per profile (LAB-3555). */
  outside?: Record<string, number>;
  members?: FakeMember[];
  results?: Record<string, ActivationEmailResult | Error>;
  /** LabOS agent access per member uid (LAB-3565); default true. An Error makes the check throw. */
  agent?: Record<string, boolean | Error>;
}) {
  const members = new Map(
    (opts.members ?? Object.keys(opts.viewers).map((uid) => ({ uid, name: `Name ${uid}` }))).map((m) => [m.uid, m])
  );
  const rows = (scope: string[] | null): MemberViewerRow[] =>
    Object.entries(opts.viewers)
      .filter(([uid]) => !scope || scope.includes(uid))
      .flatMap(([profileUid, count]) =>
        Array.from({ length: count }, (_, i) => ({ profileUid, memberUid: `v${i}`, views: 1, lastViewedAt: NOW }))
      );
  const memberViewers = {
    viewerRows: jest.fn(async (scope: string[] | null) => rows(scope)),
    outsideRows: jest.fn(async (scope: string[] | null) =>
      Object.entries(opts.outside ?? {})
        .filter(([uid]) => !scope || scope.includes(uid))
        .map(([profileUid, count]) => ({ profileUid, count, lastViewedAt: NOW }))
    ),
    summary: jest.fn(
      async (member: MemberViewersMember): Promise<MemberViewersSummary> => ({
        member,
        total: (opts.viewers[member.uid] ?? 0) + (opts.outside?.[member.uid] ?? 0),
        outsideNetwork: { count: opts.outside?.[member.uid] ?? 0, lastViewedAt: null },
        roleMix: [{ role: 'engineer', count: opts.viewers[member.uid] ?? 0 }],
        roleMixLabel: `${opts.viewers[member.uid] ?? 0} engineers`,
        viewers: [
          {
            memberUid: 'v0',
            name: 'Secret Viewer',
            imageUrl: null,
            roleTitle: null,
            teamName: null,
            isInvestor: false,
            views: 1,
            lastViewedAt: NOW.toISOString(),
          },
        ],
        missing: ['bio'],
        investorCount: 1,
      })
    ),
  };
  const prisma = {
    member: {
      findMany: jest.fn(async ({ where }) =>
        (where.uid.in as string[])
          .map((uid) => members.get(uid))
          .filter((m): m is FakeMember => Boolean(m))
          .map((m) => ({
            uid: m.uid,
            name: m.name,
            deletedAt: m.deletedAt ?? null,
            accessLevel: m.accessLevel ?? null,
            memberApproval: m.approval === null ? null : { state: m.approval ?? 'APPROVED' },
            policyAssignmentsV2: m.aspirant ? [{ uid: 'pa' }] : [],
          }))
      ),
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
  const agentAccess = {
    isEnabled: jest.fn(async (memberUid: string) => {
      const access = opts.agent?.[memberUid] ?? true;
      if (access instanceof Error) throw access;
      return access;
    }),
  };
  const runner = new MemberViewersEmailRunner(
    prisma as never,
    memberViewers as never,
    activationEmails as never,
    aws as never,
    agentAccess as never
  );
  return { runner, memberViewers, activationEmails, agentAccess, sent };
}

describe('MemberViewersEmailRunner (LAB-3547)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    process.env.MEMBER_VIEWERS_PAGE_ENABLED = 'true';
    delete process.env.ACTIVATION_M1_MEMBER_UIDS;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('mails every member with 3+ viewers once, and nobody under 3 (AC1)', async () => {
    const { runner, sent } = setup({ viewers: { alex: 5, bea: 3, cid: 2 } });
    const result = await runner.run({}, NOW);
    expect(sent.map((input) => input.memberUid).sort()).toEqual(['alex', 'bea']);
    expect(result.mode).toBe('send');
    expect(result.members.map((m) => [m.memberUid, m.status, m.recipient?.status])).toEqual([
      ['alex', 'ran', 'sent'],
      ['bea', 'ran', 'sent'],
    ]);
  });

  it('counts visitors outside the network toward the minimum, in the cron and the report (LAB-3555)', async () => {
    const { runner, sent } = setup({
      viewers: { alex: 1, bea: 0, cid: 1, dan: 2, eve: 1 },
      outside: { alex: 2, bea: 50, cid: 1, dan: 1, eve: 40 },
      members: ['alex', 'bea', 'cid', 'dan', 'eve'].map((uid) => ({ uid, name: uid })),
    });
    const result = await runner.run({}, NOW);
    // alex: 1 member + 2 visitors. dan: 2 members + 1 visitor. eve: 1 member + 40 visitors, counted up to 2.
    expect(sent.map((input) => input.memberUid).sort()).toEqual(['alex', 'dan', 'eve']);
    expect(result.members.map((m) => [m.memberUid, m.viewerCount, m.outsideNetworkCount])).toEqual([
      ['alex', 3, 2],
      ['dan', 3, 1],
      ['eve', 41, 40],
    ]);
    expect(sent[0].trackProperties).toEqual(expect.objectContaining({ viewerCount: 3, outsideNetworkCount: 2 }));
  });

  it('never mails a member whose viewers are all visitors, or who has 1 member and 1 visitor (abuse guard)', async () => {
    const { runner, sent } = setup({
      viewers: { bea: 0, cid: 1 },
      outside: { bea: 500, cid: 1 },
      members: [
        { uid: 'bea', name: 'Bea' },
        { uid: 'cid', name: 'Cid' },
      ],
    });
    const result = await runner.run({ memberUids: ['bea', 'cid'] }, NOW);
    expect(sent).toEqual([]);
    expect(result.members.map((m) => [m.memberUid, m.status, m.viewerCount])).toEqual([
      ['bea', 'too-few-viewers', 500],
      ['cid', 'too-few-viewers', 2],
    ]);
  });

  it('keeps visitors out of the cron when their profile is outside ACTIVATION_M1_MEMBER_UIDS (LAB-3555)', async () => {
    process.env.ACTIVATION_M1_MEMBER_UIDS = 'alex';
    const { runner, memberViewers, sent } = setup({ viewers: { alex: 3 }, outside: { alex: 0, bea: 5 } });
    const result = await runner.run({}, NOW);
    expect(memberViewers.outsideRows).toHaveBeenCalledWith(['alex'], NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['alex']);
    expect(result.members.map((m) => m.memberUid)).toEqual(['alex']);
  });

  it('reports the visitors of a member who is not mailed, with the same count as viewerCount (LAB-3555)', async () => {
    process.env.MEMBER_VIEWERS_PAGE_ENABLED = 'false';
    const { runner, sent } = setup({ viewers: { alex: 1 }, outside: { alex: 4 } });
    const result = await runner.run({}, NOW);
    expect(sent).toEqual([]);
    expect(result.members[0]).toEqual(
      expect.objectContaining({ status: 'page-off', viewerCount: 5, outsideNetworkCount: 4 })
    );
  });

  it('skips Job Aspirants, rejected (either model) and deleted members (AC1)', async () => {
    const { runner, sent } = setup({
      viewers: { asp: 5, rej: 5, appr: 5, gone: 5, ok: 5 },
      members: [
        { uid: 'asp', name: 'A', aspirant: true },
        { uid: 'rej', name: 'R', accessLevel: 'Rejected' },
        { uid: 'appr', name: 'P', approval: 'REJECTED' },
        { uid: 'gone', name: 'G', deletedAt: new Date('2026-01-01') },
        { uid: 'ok', name: 'O', accessLevel: 'L1', approval: 'APPROVED' },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['ok']);
    expect(Object.fromEntries(result.members.map((m) => [m.memberUid, m.status]))).toEqual({
      asp: 'job-aspirant',
      rej: 'rejected',
      appr: 'rejected',
      gone: 'unknown-member',
      ok: 'ran',
    });
  });

  it('mails only approved or verified members; pending and approval-less ones are not-approved (LAB-3565 R1)', async () => {
    const { runner, sent } = setup({
      viewers: { appr: 5, ver: 5, pend: 5, none: 5 },
      members: [
        { uid: 'appr', name: 'A', approval: 'APPROVED' },
        { uid: 'ver', name: 'V', approval: 'VERIFIED' },
        { uid: 'pend', name: 'P', approval: 'PENDING' },
        { uid: 'none', name: 'N', approval: null },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['appr', 'ver']);
    expect(result.members.map((m) => [m.memberUid, m.status, m.recipient?.status ?? null])).toEqual([
      ['appr', 'ran', 'sent'],
      ['ver', 'ran', 'sent'],
      ['pend', 'not-approved', null],
      ['none', 'not-approved', null],
    ]);
  });

  it('keeps rejected and job-aspirant ahead of not-approved (LAB-3565 R1)', async () => {
    const { runner } = setup({
      viewers: { rej: 5, asp: 5 },
      members: [
        { uid: 'rej', name: 'R', approval: 'REJECTED' },
        { uid: 'asp', name: 'A', approval: 'PENDING', aspirant: true },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(result.members.map((m) => [m.memberUid, m.status])).toEqual([
      ['rej', 'rejected'],
      ['asp', 'job-aspirant'],
    ]);
  });

  describe('the secondary link (LAB-3565 R3, R4)', () => {
    const utm = 'utm_source=activation_email&utm_medium=email&utm_campaign=m1';
    const agentUrl = `https://ui.example.com/members/alex?agent=profile&${utm}`;
    const profileUrl = `https://ui.example.com/members/alex?${utm}`;
    const AGENT = 'Keep your profile up to date with LabOS agent';
    const PROFILE = 'Keep your profile up to date';

    async function sentTo(agent: boolean | Error) {
      const { runner, agentAccess, sent } = setup({ viewers: { alex: 5 }, agent: { alex: agent } });
      const result = await runner.run({}, NOW);
      expect(agentAccess.isEnabled).toHaveBeenCalledWith('alex');
      return { result, input: sent[0] };
    }

    it('opens the LabOS agent for a member with agent access', async () => {
      const { input } = await sentTo(true);
      const html = input.html('stop');
      const text = input.text('stop');
      expect(html).toContain(`href="${agentUrl.replace(/&/g, '&amp;')}"`);
      expect(html).toContain(`>${AGENT}<`);
      expect(text).toContain(`${AGENT}: ${agentUrl}`);
      expect(html).not.toContain(`href="${profileUrl.replace(/&/g, '&amp;')}"`);
      expect(text).not.toContain(profileUrl);
    });

    it('opens the own profile, without the agent, for a member without agent access', async () => {
      const { input } = await sentTo(false);
      const html = input.html('stop');
      const text = input.text('stop');
      expect(html).toContain(`href="${profileUrl.replace(/&/g, '&amp;')}"`);
      expect(html).toContain(`>${PROFILE}<`);
      expect(text).toContain(`${PROFILE}: ${profileUrl}`);
      for (const body of [html, text]) {
        expect(body).not.toContain('agent=profile');
        expect(body).not.toContain(AGENT);
      }
    });

    it('uses the profile link and still sends when the access check throws', async () => {
      const { result, input } = await sentTo(new Error('RBAC down'));
      expect(result.members[0]).toEqual(expect.objectContaining({ status: 'ran', recipient: { status: 'sent' } }));
      expect(input.text('stop')).toContain(`${PROFILE}: ${profileUrl}`);
      expect(input.text('stop')).not.toContain('agent=profile');
    });

    it('renders the same variant per member in renderOnly', async () => {
      const { runner } = setup({
        viewers: { alex: 5, bea: 5 },
        agent: { alex: true, bea: false },
        members: [
          { uid: 'alex', name: 'Alex' },
          { uid: 'bea', name: 'Bea' },
        ],
      });
      const result = await runner.run({ memberUids: ['alex', 'bea'], renderOnly: true }, NOW);
      expect(result.members[0].email?.text).toContain(`${AGENT}: ${agentUrl}`);
      expect(result.members[1].email?.text).toContain(`${PROFILE}: https://ui.example.com/members/bea?${utm}`);
      expect(result.members[1].email?.text).not.toContain(AGENT);
    });
  });

  it('sends the M1 kind as a profile prompt with no came-back cut-off, and no viewer name (AC2, AC5)', async () => {
    const { runner, sent } = setup({ viewers: { alex: 5 } });
    await runner.run({}, NOW);
    const [input] = sent;
    expect(input).toEqual(
      expect.objectContaining({
        memberUid: 'alex',
        kind: 'member-viewers',
        notSeenSince: null,
        profilePrompt: true,
        subject: '5 people viewed your profile this month',
        preheader: 'See who they are, and finish your profile.',
        trackProperties: { viewerCount: 5, outsideNetworkCount: 0, investorCount: 1, missing: ['bio'] },
      })
    );
    expect(input.teamUid ?? null).toBeNull();
    expect(input.html('stop')).not.toContain('Secret Viewer');
    expect(input.text('stop')).not.toContain('Secret Viewer');
  });

  it('reports skips and failures per member', async () => {
    const { runner } = setup({
      viewers: { a: 3, b: 3 },
      results: { a: { status: 'skipped', reason: 'profile-updated' }, b: new Error('SES down') },
    });
    const result = await runner.run({}, NOW);
    expect(result.members.map((m) => m.recipient)).toEqual([
      { status: 'skipped', reason: 'profile-updated' },
      { status: 'failed', reason: 'error' },
    ]);
  });

  it('sends nothing while MEMBER_VIEWERS_PAGE_ENABLED is off (the button would 404)', async () => {
    process.env.MEMBER_VIEWERS_PAGE_ENABLED = 'false';
    const { runner, sent } = setup({ viewers: { alex: 5 } });
    const result = await runner.run({}, NOW);
    expect(sent).toEqual([]);
    expect(result.members[0].status).toBe('page-off');
  });

  it('limits the cron to ACTIVATION_M1_MEMBER_UIDS', async () => {
    process.env.ACTIVATION_M1_MEMBER_UIDS = ' alex , ';
    const { runner, memberViewers, sent } = setup({ viewers: { alex: 5, bea: 5 } });
    await runner.run({}, NOW);
    expect(memberViewers.viewerRows).toHaveBeenCalledWith(['alex'], NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['alex']);
  });

  it('the service route runs the given members and ignores the env scope', async () => {
    process.env.ACTIVATION_M1_MEMBER_UIDS = 'bea';
    const { runner, sent } = setup({ viewers: { alex: 5, bea: 5 } });
    const result = await runner.run({ memberUids: ['alex', 'alex', 'nobody'] }, NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['alex']);
    expect(result.members.map((m) => [m.memberUid, m.status])).toEqual([
      ['alex', 'ran'],
      ['nobody', 'unknown-member'],
    ]);
  });

  it('renderOnly sends nothing and renders every known member, with the real reason in status', async () => {
    process.env.MEMBER_VIEWERS_PAGE_ENABLED = 'false';
    delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
    const { runner, sent } = setup({
      viewers: { alex: 2, asp: 4 },
      members: [
        { uid: 'alex', name: 'Alex Morgan' },
        { uid: 'asp', name: 'Asp', aspirant: true },
      ],
    });
    const result = await runner.run({ memberUids: ['alex', 'asp', 'nobody'], renderOnly: true }, NOW);
    expect(sent).toEqual([]);
    expect(result.mode).toBe('render');
    const [alex, asp, nobody] = result.members;
    expect(alex).toEqual(
      expect.objectContaining({ status: 'too-few-viewers', recipient: { status: 'rendered' }, viewerCount: 2 })
    );
    expect(alex.email?.subject).toBe('2 people viewed your profile this month');
    expect(alex.email?.html).toContain('Hi Alex,');
    expect(alex.email?.text).toContain('Cheers,\nThe LabOS Team');
    expect(asp.status).toBe('job-aspirant');
    expect(asp.email).toBeDefined();
    expect(nobody).toEqual(expect.objectContaining({ status: 'unknown-member' }));
    expect(nobody.email).toBeUndefined();
  });

  describe('through the real ActivationEmailService (R2)', () => {
    function realSend(
      activity: { lastSeenAt: Date | null; profileUpdatedAt: Date | null },
      notificationSetting: { activationEmailsEnabled: boolean } | null = null
    ) {
      const prisma = {
        member: {
          findUnique: jest.fn(async () => ({
            email: 'alex@example.com',
            hasInactiveEmail: false,
            deletedAt: null,
            activity,
            notificationSetting,
          })),
        },
        teamActivity: { findUnique: jest.fn(async () => null) },
        activationEmailSend: { findFirst: jest.fn(async () => null) },
      };
      const aws = { isEmailServiceEnabled: () => true, sendHtmlEmail: jest.fn() };
      return new ActivationEmailService(prisma as never, aws as never, { trackEvent: jest.fn() } as never);
    }

    async function m1Input(): Promise<ActivationEmailInput> {
      const { runner, sent } = setup({ viewers: { alex: 5 } });
      await runner.run({}, NOW);
      return sent[0];
    }

    beforeEach(() => {
      // A dry run applies every rule and sends nothing.
      process.env.ACTIVATION_EMAIL_DRY_RUN = 'true';
    });

    it('pauses M1 for 90 days after the member’s own profile update', async () => {
      const input = await m1Input();
      const updated20DaysAgo = { lastSeenAt: null, profileUpdatedAt: new Date(NOW.getTime() - 20 * DAY) };
      await expect(realSend(updated20DaysAgo).send(input, NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'profile-updated',
      });
      const updated91DaysAgo = { lastSeenAt: null, profileUpdatedAt: new Date(NOW.getTime() - 91 * DAY) };
      await expect(realSend(updated91DaysAgo).send(input, NOW)).resolves.toEqual({ status: 'dry-run' });
    });

    it('still goes to a member who came back yesterday', async () => {
      const input = await m1Input();
      const seenYesterday = { lastSeenAt: new Date(NOW.getTime() - DAY), profileUpdatedAt: null };
      await expect(realSend(seenYesterday).send(input, NOW)).resolves.toEqual({ status: 'dry-run' });
    });

    it('still goes to a member active in LabOS right now (LAB-3565 R2)', async () => {
      const input = await m1Input();
      const seenNow = { lastSeenAt: NOW, profileUpdatedAt: null };
      await expect(realSend(seenNow).send(input, NOW)).resolves.toEqual({ status: 'dry-run' });
    });

    it('never goes to a member who opted out of activation emails (LAB-3565 R1)', async () => {
      const input = await m1Input();
      const seenNow = { lastSeenAt: NOW, profileUpdatedAt: null };
      await expect(realSend(seenNow, { activationEmailsEnabled: false }).send(input, NOW)).resolves.toEqual({
        status: 'skipped',
        reason: 'opted-out',
      });
    });
  });
});
