import {
  ActivationEmailService,
  type ActivationEmailInput,
  type ActivationEmailResult,
} from '../activation-emails/activation-email.service';
import { activationEmailHash, verifyActivationEmailStopToken } from '../activation-emails/activation-email-token.util';
import { TeamViewersEmailRunner } from './team-viewers-email.runner';
import type { TeamViewerRow, TeamViewersSummary, TeamViewersTeam } from './team-viewers.service';

const NOW = new Date('2026-12-02T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

type Lead = { teamUid: string; memberUid: string; name: string };

function setup(opts: {
  viewers: Record<string, number>;
  /** Signed-out visitors per team (LAB-3556). */
  outside?: Record<string, number>;
  teams?: Record<string, string>;
  leads?: Lead[];
  results?: Record<string, ActivationEmailResult | Error>;
  recentTeams?: string[];
}) {
  const teams: Record<string, string> =
    opts.teams ?? Object.fromEntries(Object.keys(opts.viewers).map((uid) => [uid, uid]));
  const rows = (scope: string[] | null): TeamViewerRow[] =>
    Object.entries(opts.viewers)
      .filter(([uid]) => !scope || scope.includes(uid))
      .flatMap(([teamUid, count]) =>
        Array.from({ length: count }, (_, i) => ({ teamUid, memberUid: `v${i}`, views: 1, lastViewedAt: NOW }))
      );
  const teamViewers = {
    viewerRows: jest.fn(async (scope: string[] | null) => rows(scope)),
    outsideRows: jest.fn(async (scope: string[] | null) =>
      Object.entries(opts.outside ?? {})
        .filter(([uid]) => !scope || scope.includes(uid))
        .map(([teamUid, count]) => ({ teamUid, count, lastViewedAt: NOW }))
    ),
    liveTeam: jest.fn(),
    summary: jest.fn(
      async (team: TeamViewersTeam): Promise<TeamViewersSummary> => ({
        team,
        total: (opts.viewers[team.uid] ?? 0) + (opts.outside?.[team.uid] ?? 0),
        outsideNetwork: { count: opts.outside?.[team.uid] ?? 0, lastViewedAt: null },
        roleMix: [{ role: 'engineer', count: opts.viewers[team.uid] ?? 0 }],
        roleMixLabel: `${opts.viewers[team.uid] ?? 0} engineers`,
        viewers: [],
        missing: ['focusAreas'],
        investorCount: 0,
      })
    ),
  };
  const prisma = {
    member: {
      findUnique: jest.fn(async ({ where }) => ({ email: `${where.uid}@example.com` })),
    },
    team: {
      findMany: jest.fn(async ({ where }) =>
        (where.uid.in as string[]).filter((uid) => uid in teams).map((uid) => ({ uid, name: teams[uid], logo: null }))
      ),
    },
    activationEmailSend: {
      findMany: jest.fn(async () => (opts.recentTeams ?? []).map((teamUid) => ({ teamUid }))),
    },
    teamMemberRole: {
      findMany: jest.fn(async ({ where }) =>
        (opts.leads ?? [])
          .filter((lead) => (where.teamUid.in as string[]).includes(lead.teamUid))
          .map((lead) => ({ teamUid: lead.teamUid, memberUid: lead.memberUid, member: { name: lead.name } }))
      ),
    },
  };
  const sent: ActivationEmailInput[] = [];
  const activationEmails = {
    send: jest.fn(async (input: ActivationEmailInput): Promise<ActivationEmailResult> => {
      sent.push(input);
      const result = opts.results?.[`${input.memberUid}:${input.teamUid}`];
      if (result instanceof Error) throw result;
      return result ?? { status: 'sent' };
    }),
  };
  const aws = { isEmailServiceEnabled: jest.fn(() => true) };
  const runner = new TeamViewersEmailRunner(
    prisma as never,
    teamViewers as never,
    activationEmails as never,
    aws as never
  );
  return { runner, prisma, teamViewers, activationEmails, sent };
}

describe('TeamViewersEmailRunner (LAB-3504)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    delete process.env.ACTIVATION_F1_TEAM_UIDS;
    delete process.env.ACTIVATION_F1_INACTIVE_DAYS;
    delete process.env.TEAM_VIEWERS_PAGE_ENABLED;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('sends nothing for a team with 3 viewers, one under F1_MIN_VIEWERS', async () => {
    const { runner, activationEmails, prisma } = setup({
      viewers: { acme: 3 },
      leads: [{ teamUid: 'acme', memberUid: 'lead', name: 'Maria' }],
    });
    const result = await runner.run({}, NOW);
    expect(activationEmails.send).not.toHaveBeenCalled();
    expect(prisma.teamMemberRole.findMany).not.toHaveBeenCalled();
    expect(result.teams).toEqual([]);
  });

  it('sends F1 to every lead of a team with 5 viewers, through the shared send', async () => {
    const { runner, sent } = setup({
      viewers: { acme: 5 },
      teams: { acme: 'Acme' },
      leads: [
        { teamUid: 'acme', memberUid: 'lead1', name: 'Maria Lopez' },
        { teamUid: 'acme', memberUid: 'lead2', name: 'Ann' },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['lead1', 'lead2']);
    expect(sent[0]).toEqual(
      expect.objectContaining({
        kind: 'team-viewers',
        teamUid: 'acme',
        profilePrompt: false,
        notSeenSince: null,
        subject: '5 people viewed Acme in the last 2 weeks',
        trackProperties: { viewerCount: 5, outsideNetworkCount: 0, investorCount: 0, missing: ['focusAreas'] },
      })
    );
    expect(sent[0].html('stop')).toContain('Hi Maria,');
    expect(result.mode).toBe('send');
    expect(result.teams).toEqual([
      expect.objectContaining({
        teamUid: 'acme',
        status: 'ran',
        viewerCount: 5,
        roleMixLabel: '5 engineers',
        recipients: [
          { memberUid: 'lead1', status: 'sent' },
          { memberUid: 'lead2', status: 'sent' },
        ],
      }),
    ]);
  });

  it('skips a team emailed in the last 14 days and still sends the lead their other team', async () => {
    const { runner, sent } = setup({
      viewers: { acme: 7, beta: 5 },
      teams: { acme: 'Acme', beta: 'Beta' },
      recentTeams: ['acme'],
      leads: [
        { teamUid: 'acme', memberUid: 'lead', name: 'Ann' },
        { teamUid: 'beta', memberUid: 'lead', name: 'Ann' },
      ],
    });
    const result = await runner.run({}, NOW);
    expect(sent.map((input) => input.teamUid)).toEqual(['beta']);
    expect(result.teams.find((team) => team.teamUid === 'acme')?.recipients).toEqual([
      { memberUid: 'lead', status: 'skipped', reason: 'cap' },
    ]);
  });

  it('picks current, live, not rejected leads; every lead and no cut-off while ACTIVATION_F1_INACTIVE_DAYS is unset', async () => {
    const { runner, prisma } = setup({ viewers: { acme: 5 }, leads: [] });
    await runner.run({}, NOW);
    expect(prisma.teamMemberRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          teamUid: { in: ['acme'] },
          teamLead: true,
          OR: [{ endDate: null }, { endDate: { gt: NOW } }],
          member: {
            deletedAt: null,
            AND: [
              { OR: [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }] },
              { NOT: { memberApproval: { state: 'REJECTED' } } },
            ],
          },
        },
      })
    );
  });

  it('asks only live teams for leads, so a lead of an INACTIVE team gets nothing (LAB-3534 R1)', async () => {
    const { runner, prisma, sent } = setup({
      viewers: { acme: 5, gone: 6 },
      teams: { acme: 'Acme' },
      leads: [
        { teamUid: 'acme', memberUid: 'lead', name: 'Maria' },
        { teamUid: 'gone', memberUid: 'old', name: 'Old' },
      ],
    });
    await runner.run({}, NOW);
    expect(prisma.team.findMany.mock.calls[0][0].where).toEqual({
      uid: { in: ['acme', 'gone'] },
      status: { not: 'INACTIVE' },
    });
    expect(prisma.teamMemberRole.findMany.mock.calls[0][0].where.teamUid).toEqual({ in: ['acme'] });
    expect(sent.map((input) => input.memberUid)).toEqual(['lead']);
  });

  it('sends F1 to a lead whose own and team profile were updated yesterday (LAB-3534 R2)', async () => {
    const { runner, sent } = setup({
      viewers: { acme: 5 },
      teams: { acme: 'Acme' },
      leads: [{ teamUid: 'acme', memberUid: 'lead', name: 'Maria' }],
    });
    await runner.run({}, NOW);
    // The runner's input through the real send rules, with both profiles updated a day ago.
    const yesterday = new Date(NOW.getTime() - DAY);
    const tx = {
      $queryRaw: jest.fn(async () => []),
      activationEmailSend: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async () => ({ uid: 'send-1' })),
      },
    };
    const prisma = {
      member: {
        findUnique: jest.fn(async () => ({
          email: 'lead@example.com',
          hasInactiveEmail: false,
          deletedAt: null,
          activity: { lastSeenAt: null, profileUpdatedAt: yesterday },
          notificationSetting: null,
        })),
      },
      teamActivity: { findUnique: jest.fn(async () => ({ profileUpdatedAt: yesterday })) },
      activationEmailSend: tx.activationEmailSend,
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const aws = {
      isEmailServiceEnabled: jest.fn(() => true),
      sendHtmlEmail: jest.fn(async () => ({ MessageId: 'm-1' })),
    };
    const analytics = { trackEvent: jest.fn(async () => undefined) };
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'r2-secret';
    process.env.WEB_API_BASE_URL = 'https://api.example.com';
    const service = new ActivationEmailService(prisma as never, aws as never, analytics as never);
    await expect(service.send(sent[0], NOW)).resolves.toEqual({ status: 'sent' });
    expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
  });

  it('with ACTIVATION_F1_INACTIVE_DAYS picks only leads not seen since and passes the cut-off to the send', async () => {
    process.env.ACTIVATION_F1_INACTIVE_DAYS = '30';
    const cutoff = new Date(NOW.getTime() - 30 * DAY);
    const { runner, prisma, sent } = setup({
      viewers: { acme: 5 },
      leads: [{ teamUid: 'acme', memberUid: 'lead', name: 'Maria' }],
    });
    await runner.run({}, NOW);
    const where = prisma.teamMemberRole.findMany.mock.calls[0][0].where;
    expect(where.member.AND).toContainEqual({
      OR: [
        { activity: { is: null } },
        { activity: { is: { lastSeenAt: null } } },
        { activity: { is: { lastSeenAt: { lt: cutoff } } } },
      ],
    });
    expect(sent[0].notSeenSince).toEqual(cutoff);
  });

  it('keeps only the allowlisted teams in the cron run', async () => {
    process.env.ACTIVATION_F1_TEAM_UIDS = 'acme, beta';
    const { runner, teamViewers, sent } = setup({
      viewers: { acme: 5, gamma: 7 },
      leads: [
        { teamUid: 'acme', memberUid: 'a', name: 'A' },
        { teamUid: 'gamma', memberUid: 'g', name: 'G' },
      ],
    });
    await runner.run({}, NOW);
    expect(teamViewers.viewerRows).toHaveBeenCalledWith(['acme', 'beta'], NOW);
    expect(sent.map((input) => input.teamUid)).toEqual(['acme']);
  });

  describe('visitors outside the network (LAB-3556)', () => {
    const leadsOf = (uids: string[]) => uids.map((uid) => ({ teamUid: uid, memberUid: `lead-${uid}`, name: uid }));

    it('counts visitors toward the minimum, in the cron, the report and the tracked event', async () => {
      const { runner, sent } = setup({
        viewers: { acme: 2, beta: 3, gamma: 1, delta: 4 },
        outside: { acme: 2, beta: 1, gamma: 40, delta: 0 },
        leads: leadsOf(['acme', 'beta', 'gamma', 'delta']),
      });
      const result = await runner.run({}, NOW);
      // acme: 2 members + 2 visitors. beta: 3 + 1. gamma: 1 member + 40 visitors, counted up to 2, so 3: not enough.
      expect(sent.map((input) => input.teamUid).sort()).toEqual(['acme', 'beta', 'delta']);
      expect(result.teams.map((t) => [t.teamUid, t.status, t.viewerCount, t.outsideNetworkCount]).sort()).toEqual([
        ['acme', 'ran', 4, 2],
        ['beta', 'ran', 4, 1],
        ['delta', 'ran', 4, 0],
      ]);
      const acme = sent.find((input) => input.teamUid === 'acme');
      expect(acme?.trackProperties).toEqual(expect.objectContaining({ viewerCount: 4, outsideNetworkCount: 2 }));
      expect(acme?.subject).toBe('4 people viewed acme in the last 2 weeks');
      expect(acme?.text('stop')).toContain('2 members and 2 visitors outside the network viewed acme’s profile');
    });

    it('never mails a team whose viewers are all visitors, or that needs more than 2 visitors (abuse guard)', async () => {
      const { runner, sent } = setup({
        viewers: { anon: 0, two: 1, three: 2 },
        outside: { anon: 500, two: 2, three: 1 },
        leads: leadsOf(['anon', 'two', 'three']),
      });
      const result = await runner.run({ teamUids: ['anon', 'two', 'three'] }, NOW);
      expect(sent).toEqual([]);
      expect(result.teams.map((t) => [t.teamUid, t.status, t.viewerCount, t.outsideNetworkCount])).toEqual([
        ['anon', 'too-few-viewers', 500, 500],
        ['two', 'too-few-viewers', 3, 2],
        ['three', 'too-few-viewers', 3, 1],
      ]);
    });

    it('keeps visitors out of the cron when their team is outside ACTIVATION_F1_TEAM_UIDS', async () => {
      process.env.ACTIVATION_F1_TEAM_UIDS = 'acme';
      const { runner, teamViewers, sent } = setup({
        viewers: { acme: 2, beta: 4 },
        outside: { acme: 2, beta: 5 },
        leads: leadsOf(['acme', 'beta']),
      });
      const result = await runner.run({}, NOW);
      expect(teamViewers.outsideRows).toHaveBeenCalledWith(['acme'], NOW);
      expect(sent.map((input) => input.teamUid)).toEqual(['acme']);
      expect(result.teams.map((t) => t.teamUid)).toEqual(['acme']);
    });

    it('reports the visitors of a team that is not mailed, with the same count as viewerCount', async () => {
      const { runner, sent } = setup({ viewers: { acme: 5 }, outside: { acme: 3 } });
      const result = await runner.run({ teamUids: ['acme'] }, NOW);
      expect(sent).toEqual([]);
      expect(result.teams[0]).toEqual(
        expect.objectContaining({ status: 'no-leads', viewerCount: 8, outsideNetworkCount: 3 })
      );
    });

    it('sends a lead about the team with the most viewers, visitors included', async () => {
      const { runner, sent } = setup({
        viewers: { acme: 4, beta: 5 },
        outside: { acme: 3 },
        leads: [
          { teamUid: 'acme', memberUid: 'lead', name: 'L' },
          { teamUid: 'beta', memberUid: 'lead', name: 'L' },
        ],
      });
      await runner.run({}, NOW);
      expect(sent.map((input) => input.teamUid)).toEqual(['acme']);
    });
  });

  describe('a lead of several qualifying teams', () => {
    const leads = [
      { teamUid: 'beta', memberUid: 'lead', name: 'Maria' },
      { teamUid: 'acme', memberUid: 'lead', name: 'Maria' },
    ];

    it('gets one email, about the most viewed team', async () => {
      const { runner, sent } = setup({ viewers: { acme: 7, beta: 5 }, leads });
      const result = await runner.run({}, NOW);
      expect(sent.map((input) => input.teamUid)).toEqual(['acme']);
      expect(result.teams.find((team) => team.teamUid === 'beta')?.recipients).toEqual([
        { memberUid: 'lead', status: 'not-sent' },
      ]);
    });

    it.each(['cap', 'came-back', 'opted-out', 'no-email', 'profile-updated'] as const)(
      'stops after a %s skip and tries no other team',
      async (reason) => {
        const { runner, sent } = setup({
          viewers: { acme: 7, beta: 5 },
          leads,
          results: { 'lead:acme': { status: 'skipped', reason } },
        });
        const result = await runner.run({}, NOW);
        expect(sent.map((input) => input.teamUid)).toEqual(['acme']);
        expect(result.teams.find((team) => team.teamUid === 'beta')?.recipients).toEqual([
          { memberUid: 'lead', status: 'not-sent' },
        ]);
      }
    );

    it("ranks a lead's teams with visitors capped at 2, so fake visitors cannot pick the team (LAB-3556)", async () => {
      const { runner, sent } = setup({
        viewers: { acme: 4, beta: 2 },
        outside: { acme: 0, beta: 500 },
        leads,
      });
      await runner.run({}, NOW);
      // beta has 502 viewers in all but ranks as 2 + 2 = 4 against acme's 4; the tie goes by name (acme).
      expect(sent.map((input) => input.teamUid)).toEqual(['acme']);
    });

    it('breaks a tie in viewers by team name', async () => {
      const { runner, sent } = setup({
        viewers: { t1: 5, t2: 5 },
        teams: { t1: 'Zeta', t2: 'Alpha' },
        leads: [
          { teamUid: 't1', memberUid: 'lead', name: 'Maria' },
          { teamUid: 't2', memberUid: 'lead', name: 'Maria' },
        ],
      });
      await runner.run({}, NOW);
      expect(sent.map((input) => input.teamUid)).toEqual(['t2']);
    });
  });

  it('logs a send that throws and goes on with the next lead', async () => {
    const { runner, sent } = setup({
      viewers: { acme: 5 },
      leads: [
        { teamUid: 'acme', memberUid: 'lead1', name: 'A' },
        { teamUid: 'acme', memberUid: 'lead2', name: 'B' },
      ],
      results: { 'lead1:acme': new Error('ACTIVATION_EMAIL_TOKEN_SECRET is not set') },
    });
    const result = await runner.run({}, NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['lead1', 'lead2']);
    expect(result.teams[0].recipients).toEqual([
      { memberUid: 'lead1', status: 'failed', reason: 'error' },
      { memberUid: 'lead2', status: 'sent' },
    ]);
  });

  describe('service route runs', () => {
    it('ignore the allowlist and report every requested team', async () => {
      process.env.ACTIVATION_F1_TEAM_UIDS = 'other';
      const { runner, teamViewers } = setup({
        viewers: { acme: 5, small: 3, nolead: 6 },
        leads: [{ teamUid: 'acme', memberUid: 'lead', name: 'A' }],
      });
      const result = await runner.run({ teamUids: ['acme', 'small', 'nolead', 'ghost'] }, NOW);
      expect(teamViewers.viewerRows).toHaveBeenCalledWith(['acme', 'small', 'nolead', 'ghost'], NOW);
      expect(result.teams.map((team) => [team.teamUid, team.status])).toEqual([
        ['acme', 'ran'],
        ['small', 'too-few-viewers'],
        ['nolead', 'no-leads'],
        ['ghost', 'unknown-team'],
      ]);
    });

    it('with renderOnly send nothing and return the email, also under 4 viewers', async () => {
      const { runner, activationEmails } = setup({
        viewers: { small: 3 },
        teams: { small: 'Small Co' },
        leads: [
          { teamUid: 'small', memberUid: 'zed', name: 'Zed' },
          { teamUid: 'small', memberUid: 'ann', name: 'Ann' },
        ],
      });
      const result = await runner.run({ teamUids: ['small'], renderOnly: true }, NOW);
      expect(activationEmails.send).not.toHaveBeenCalled();
      expect(result.mode).toBe('render');
      const team = result.teams[0];
      expect(team.status).toBe('too-few-viewers');
      expect(team.email?.subject).toBe('3 people viewed Small Co in the last 2 weeks');
      expect(team.email?.html).toContain('Hi Ann,');
      expect(team.email?.html).toContain('Manage preferences');
      expect(team.email?.html).toContain('/settings/email/stop?token=preview');
      expect(team.email?.text).toContain('Unsubscribe: https://ui.example.com/settings/email/stop?token=preview');
      expect(team.recipients).toEqual([
        { memberUid: 'ann', status: 'rendered' },
        { memberUid: 'zed', status: 'not-sent' },
      ]);
    });

    describe('with a token secret', () => {
      const saved = process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
      beforeEach(() => {
        process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'render-secret';
      });
      afterEach(() => {
        if (saved === undefined) delete process.env.ACTIVATION_EMAIL_TOKEN_SECRET;
        else process.env.ACTIVATION_EMAIL_TOKEN_SECRET = saved;
      });

      it('renderOnly puts a real stop token for the rendered lead in the Unsubscribe link', async () => {
        const { runner, prisma } = setup({
          viewers: { small: 3 },
          teams: { small: 'Small Co' },
          leads: [
            { teamUid: 'small', memberUid: 'zed', name: 'Zed' },
            { teamUid: 'small', memberUid: 'ann', name: 'Ann' },
          ],
        });
        const result = await runner.run({ teamUids: ['small'], renderOnly: true }, NOW);
        const text = result.teams[0].email?.text ?? '';
        const token = decodeURIComponent(/stop\?token=([^&\s]+)/.exec(text)?.[1] ?? '');
        expect(token).not.toBe('preview');
        const payload = verifyActivationEmailStopToken(token, Number.MAX_SAFE_INTEGER);
        expect(payload.memberUid).toBe('ann');
        expect(payload.emailHash).toBe(activationEmailHash('ann@example.com'));
        expect(result.teams[0].email?.html).toContain(encodeURIComponent(token));
        expect(prisma.member.findUnique).toHaveBeenCalledWith({ where: { uid: 'ann' }, select: { email: true } });
      });

      it('renderOnly for a team with no lead keeps the placeholder', async () => {
        const { runner } = setup({ viewers: { small: 3 }, teams: { small: 'Small Co' }, leads: [] });
        const result = await runner.run({ teamUids: ['small'], renderOnly: true }, NOW);
        expect(result.teams[0].email?.text).toContain('/settings/email/stop?token=preview');
      });
    });
  });
});
