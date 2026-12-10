import { Logger } from '@nestjs/common';
import { AddDealEmailRunResponseSchema } from 'libs/contracts/src/schema/add-deal-email';
import { ActivationEmailService } from '../activation-emails/activation-email.service';
import { activationEmailHash, verifyActivationEmailStopToken } from '../activation-emails/activation-email-token.util';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { TeamViewersEmailRunner } from '../team-viewers/team-viewers-email.runner';
import { AddDealEmailRunner } from './add-deal-email.runner';

/**
 * F2 end to end over the in-memory Prisma, which evaluates the real `where` arguments: the real reads, F1's real lead
 * rule and the real `ActivationEmailService`. Only SES and PostHog are fakes.
 */

const ALL = { allTeams: true } as const;
const NOW = new Date('2026-12-14T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type Row = Record<string, unknown>;

const team = (uid: string, over: Row = {}): Row => ({
  uid,
  name: uid,
  shortDescription: null,
  status: 'ACTIVE',
  accessLevel: 'L1',
  ...over,
});
const project = (maintainingTeamUid: string, over: Row = {}): Row => ({
  uid: `p-${maintainingTeamUid}`,
  maintainingTeamUid,
  isDeleted: false,
  ...over,
});
const member = (uid: string, over: Row = {}): Row => ({
  uid,
  name: `${uid} Person`,
  email: `${uid}@example.com`,
  deletedAt: null,
  accessLevel: 'L4',
  memberApproval: { state: 'APPROVED' },
  notificationSetting: null,
  activity: null,
  ...over,
});
const role = (teamUid: string, memberUid: string, over: Row = {}): Row => ({
  teamUid,
  memberUid,
  teamLead: true,
  endDate: null,
  ...over,
});
const sentRow = (memberUid: string, teamUid: string | null, sentAt: Date, kind = 'add-deal'): Row => ({
  uid: `s-${memberUid}-${teamUid}-${kind}`,
  memberUid,
  teamUid,
  kind,
  sentAt,
});

function setup(
  tables: {
    teams?: Row[];
    projects?: Row[];
    deals?: Row[];
    submissions?: Row[];
    members?: Row[];
    roles?: Row[];
    sends?: Row[];
  } = {}
) {
  const teams = tables.teams ?? [team('acme')];
  const db = new InMemoryPrisma({
    team: teams,
    project: tables.projects ?? teams.map(({ uid }) => project(String(uid))),
    deal: tables.deals ?? [],
    dealSubmission: tables.submissions ?? [],
    member: tables.members ?? [member('maria')],
    teamMemberRole: tables.roles ?? teams.map(({ uid }) => role(String(uid), 'maria')),
    activationEmailSend: tables.sends ?? [],
  });
  const prisma = db.client();
  const aws = { isEmailServiceEnabled: jest.fn(() => true), sendHtmlEmail: jest.fn().mockResolvedValue({}) };
  const analytics = { trackEvent: jest.fn().mockResolvedValue(undefined) };
  const send = new ActivationEmailService(prisma as never, aws as never, analytics as never);
  const f1 = new TeamViewersEmailRunner(prisma as never, {} as never, send, aws as never);
  const runner = new AddDealEmailRunner(prisma as never, f1, send, aws as never);
  const mails = () => aws.sendHtmlEmail.mock.calls.map(([mail]) => `${mail.to[0]}: ${mail.subject}`);
  return { runner, aws, analytics, mails, sends: () => db.all('activationEmailSend') };
}

const about = (uid: string, memberUid = 'maria') => `${memberUid}@example.com: Put ${uid} in front of the PL network`;
const statuses = (result: Awaited<ReturnType<AddDealEmailRunner['run']>>) =>
  Object.fromEntries(result.teams.map((entry) => [entry.teamUid, entry.status]));

describe('AddDealEmailRunner (LAB-3598)', () => {
  const env = { ...process.env };
  let logged: string[];
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.WEB_API_BASE_URL = 'https://api.example.com';
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'test-secret';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    process.env.ACTIVATION_F2_ENABLED = 'true';
    process.env.LABOS_EMAIL = 'labos@example.com';
    logged = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((message) => void logged.push(String(message)));
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('sends F2 to the lead of a network team with a product and no deal, records and tracks it, and copies nobody', async () => {
    const { runner, aws, analytics, mails, sends } = setup();
    const result = await runner.run(ALL, NOW);
    expect(mails()).toEqual([about('acme')]);
    expect(aws.sendHtmlEmail.mock.calls[0][0].bcc).toEqual([]);
    expect(sends()).toEqual([
      expect.objectContaining({ memberUid: 'maria', kind: 'add-deal', teamUid: 'acme', sentAt: NOW }),
    ]);
    expect(analytics.trackEvent).toHaveBeenCalledWith({
      name: 'activation-email-sent',
      distinctId: 'maria',
      properties: { kind: 'add-deal', teamUid: 'acme' },
    });
    expect(result).toEqual({
      mode: 'send',
      teams: [
        {
          teamUid: 'acme',
          teamName: 'acme',
          status: 'ran',
          recipients: [{ memberUid: 'maria', status: 'sent' }],
        },
      ],
    });
  });

  describe('which teams qualify', () => {
    it('takes live teams that are not L0 (no access level counts as public)', async () => {
      const { runner, mails } = setup({
        teams: [
          team('gone', { status: 'INACTIVE' }),
          team('hidden', { accessLevel: 'L0' }),
          team('none', { accessLevel: null }),
        ],
        roles: [role('gone', 'a'), role('hidden', 'b'), role('none', 'c')],
        members: [member('a'), member('b'), member('c')],
      });
      expect(statuses(await runner.run(ALL, NOW))).toEqual({ hidden: 'not-network-team', none: 'ran' });
      expect(statuses(await runner.run({ teamUids: ['gone', 'hidden', 'nobody'] }, NOW))).toEqual({
        gone: 'unknown-team',
        hidden: 'not-network-team',
        nobody: 'unknown-team',
      });
      expect(mails()).toEqual([about('none', 'c')]);
    });

    it('needs a maintained project that is not deleted', async () => {
      const { runner, mails } = setup({
        teams: [team('bare'), team('deleted')],
        projects: [project('deleted', { isDeleted: true }), project('other')],
      });
      expect((await runner.run(ALL, NOW)).teams).toEqual([]);
      expect(statuses(await runner.run({ teamUids: ['bare', 'deleted'] }, NOW))).toEqual({
        bare: 'no-product',
        deleted: 'no-product',
      });
      expect(mails()).toEqual([]);
    });

    it.each([
      ['DRAFT', 'deal-listed'],
      ['ACTIVE', 'deal-listed'],
      ['DEACTIVATED', 'ran'],
    ])('a %s deal of the team gives %s', async (dealStatus, expected) => {
      const { runner, mails } = setup({ deals: [{ uid: 'd', vendorTeamUid: 'acme', status: dealStatus }] });
      expect(statuses(await runner.run(ALL, NOW))).toEqual({ acme: expected });
      expect(mails()).toEqual(expected === 'ran' ? [about('acme')] : []);
    });

    it('finds a listed deal next to a deactivated one, and ignores a deal of another team or of no team', async () => {
      const { runner } = setup({
        teams: [team('acme'), team('beta')],
        deals: [
          { uid: 'd1', vendorTeamUid: 'acme', status: 'DEACTIVATED' },
          { uid: 'd2', vendorTeamUid: 'acme', status: 'ACTIVE' },
          { uid: 'd3', vendorTeamUid: null, vendorName: 'Somebody else', status: 'ACTIVE' },
        ],
      });
      expect(statuses(await runner.run(ALL, NOW))).toEqual({ acme: 'deal-listed', beta: 'ran' });
    });

    it.each([
      ['an open submission as author', { authorTeamUid: 'acme', status: 'OPEN' }, 'deal-submitted'],
      ['an open submission as vendor', { vendorTeamUid: 'acme', status: 'OPEN' }, 'deal-submitted'],
      ['a rejected submission', { authorTeamUid: 'acme', vendorTeamUid: 'acme', status: 'REJECTED' }, 'ran'],
      ['an approved submission as author', { authorTeamUid: 'acme', status: 'APPROVED' }, 'deal-listed'],
      ['an open submission that names only the vendor', { vendorName: ' ACME ', status: 'OPEN' }, 'deal-submitted'],
      ['a rejected submission that names only the vendor', { vendorName: 'acme', status: 'REJECTED' }, 'ran'],
      ['an open submission that names another vendor', { vendorName: 'acme labs', status: 'OPEN' }, 'ran'],
      [
        'an open submission of that name linked to another team',
        { vendorName: 'acme', vendorTeamUid: 'other', status: 'OPEN' },
        'ran',
      ],
    ])('%s', async (_label, submission, expected) => {
      const { runner, mails } = setup({ submissions: [{ uid: 's', ...submission }] });
      expect(statuses(await runner.run(ALL, NOW))).toEqual({ acme: expected });
      expect(mails()).toHaveLength(expected === 'ran' ? 1 : 0);
    });
  });

  it.each([
    ['a draft deal that names only the vendor', { vendorName: 'Acme', status: 'DRAFT' }, 'deal-listed'],
    ['an active deal that names only the vendor', { vendorName: '  aCME ', status: 'ACTIVE' }, 'deal-listed'],
    ['a deactivated deal that names only the vendor', { vendorName: 'Acme', status: 'DEACTIVATED' }, 'ran'],
    [
      'an active deal of that name linked to another team',
      { vendorName: 'Acme', vendorTeamUid: 'b', status: 'ACTIVE' },
      'ran',
    ],
  ])('%s', async (_label, deal, expected) => {
    const { runner, mails } = setup({ teams: [team('acme', { name: 'ACME ' })], deals: [{ uid: 'd', ...deal }] });
    expect(statuses(await runner.run(ALL, NOW))).toEqual({ acme: expected });
    expect(mails()).toHaveLength(expected === 'ran' ? 1 : 0);
  });

  it('mails nobody about a deal approved from the form: linked to no team, with the submission approved', async () => {
    const { runner, mails } = setup({
      deals: [{ uid: 'd', vendorName: 'acme', vendorTeamUid: null, status: 'ACTIVE' }],
      submissions: [{ uid: 's', authorTeamUid: 'acme', vendorTeamUid: null, status: 'APPROVED' }],
    });
    expect(statuses(await runner.run(ALL, NOW))).toEqual({ acme: 'deal-listed' });
    expect(mails()).toEqual([]);
  });

  it('counts an approved submission next to an open one as a listed deal', async () => {
    const { runner } = setup({
      submissions: [
        { uid: 's1', authorTeamUid: 'acme', status: 'OPEN' },
        { uid: 's2', authorTeamUid: 'acme', status: 'APPROVED' },
      ],
    });
    expect(statuses(await runner.run(ALL, NOW))).toEqual({ acme: 'deal-listed' });
  });

  it('mails every current lead, and only them (the F1 rule)', async () => {
    const people = ['lead', 'ending', 'plain', 'ended', 'deleted', 'level', 'approval'];
    const { runner, mails } = setup({
      teams: [team('acme'), team('empty')],
      members: people.map((uid) =>
        member(uid, {
          ...(uid === 'deleted' ? { deletedAt: daysAgo(1) } : {}),
          ...(uid === 'level' ? { accessLevel: 'Rejected' } : {}),
          ...(uid === 'approval' ? { memberApproval: { state: 'REJECTED' } } : {}),
        })
      ),
      roles: [
        ...people.map((uid) =>
          role('acme', uid, {
            ...(uid === 'plain' ? { teamLead: false } : {}),
            ...(uid === 'ended' ? { endDate: daysAgo(1) } : {}),
            ...(uid === 'ending' ? { endDate: new Date(NOW.getTime() + DAY) } : {}),
          })
        ),
        role('empty', 'plain', { teamLead: false }),
      ],
    });
    expect(statuses(await runner.run(ALL, NOW))).toEqual({ acme: 'ran', empty: 'no-leads' });
    expect(mails()).toEqual([about('acme', 'lead'), about('acme', 'ending')]);
  });

  describe('once per lead and team, ever', () => {
    it('never mails the same lead about the same team again, and does mail another lead', async () => {
      const { runner, mails } = setup({
        members: [member('maria'), member('ann')],
        roles: [role('acme', 'maria'), role('acme', 'ann')],
        sends: [sentRow('maria', 'acme', daysAgo(900))],
      });
      const result = await runner.run(ALL, NOW);
      expect(mails()).toEqual([about('acme', 'ann')]);
      expect(result.teams[0].recipients).toEqual([
        { memberUid: 'maria', status: 'skipped', reason: 'cap' },
        { memberUid: 'ann', status: 'sent' },
      ]);
    });

    it('is not blocked by another activation email about the same team 30 days ago', async () => {
      const { runner, mails } = setup({ sends: [sentRow('maria', 'acme', daysAgo(30), 'team-viewers')] });
      const result = await runner.run(ALL, NOW);
      expect(result.teams[0].recipients).toEqual([{ memberUid: 'maria', status: 'sent' }]);
      expect(mails()).toEqual([about('acme')]);
    });

    it('sends a lead of two teams one email per run, by team name, and the other one in a later run', async () => {
      const { runner, mails } = setup({ teams: [team('beta'), team('acme')] });
      const first = await runner.run(ALL, NOW);
      expect(mails()).toEqual([about('acme')]);
      expect(first.teams.map((entry) => entry.recipients)).toEqual([
        [{ memberUid: 'maria', status: 'sent' }],
        [{ memberUid: 'maria', status: 'not-sent', reason: 'other-team' }],
      ]);

      // The next day the 7-day gap blocks it; 7 UTC dates later only the second team is left.
      await runner.run(ALL, new Date(NOW.getTime() + DAY));
      expect(mails()).toHaveLength(1);
      await runner.run(ALL, new Date(NOW.getTime() + 7 * DAY));
      expect(mails()).toEqual([about('acme'), about('beta')]);
      await runner.run(ALL, new Date(NOW.getTime() + 400 * DAY));
      expect(mails()).toHaveLength(2);
    });

    it('skips a lead who got another activation email in the last 7 days, and opted-out leads', async () => {
      const { runner, mails } = setup({
        members: [member('maria'), member('ann', { notificationSetting: { activationEmailsEnabled: false } })],
        roles: [role('acme', 'maria'), role('acme', 'ann')],
        sends: [sentRow('maria', null, daysAgo(6), 'member-viewers')],
      });
      const result = await runner.run(ALL, NOW);
      expect(mails()).toEqual([]);
      expect(result.teams[0].recipients).toEqual([
        { memberUid: 'maria', status: 'skipped', reason: 'cap' },
        { memberUid: 'ann', status: 'skipped', reason: 'opted-out' },
      ]);
    });

    it('goes to a lead who was on LabOS today and edited their profile yesterday', async () => {
      const { runner, mails } = setup({
        members: [member('maria', { activity: { lastSeenAt: NOW, profileUpdatedAt: daysAgo(1) } })],
      });
      await runner.run(ALL, NOW);
      expect(mails()).toEqual([about('acme')]);
    });
  });

  describe('nothing goes out', () => {
    it.each([undefined, 'false', 'TRUE'])(
      'while ACTIVATION_F2_ENABLED is %s: the run lists who would get F2',
      async (value) => {
        if (value === undefined) delete process.env.ACTIVATION_F2_ENABLED;
        else process.env.ACTIVATION_F2_ENABLED = value;
        const { runner, mails, sends } = setup({ deals: [{ uid: 'd', vendorTeamUid: 'beta', status: 'ACTIVE' }] });
        const result = await runner.run(ALL, NOW);
        expect(mails()).toEqual([]);
        expect(sends()).toEqual([]);
        expect(result.mode).toBe('disabled');
        expect(result.teams[0]).toEqual(
          expect.objectContaining({
            status: 'ran',
            recipients: [{ memberUid: 'maria', status: 'not-sent', reason: 'disabled' }],
          })
        );
        expect(AddDealEmailRunResponseSchema.parse(result)).toEqual(result);
      }
    );

    it('while F2 is off, and the list has the same leads and skips as a dry run', async () => {
      const people = ['ok', 'capped', 'optout', 'nomail', 'before'];
      const tables = {
        teams: [team('acme'), team('beta')],
        members: people.map((uid) =>
          member(uid, {
            ...(uid === 'optout' ? { notificationSetting: { activationEmailsEnabled: false } } : {}),
            ...(uid === 'nomail' ? { email: null } : {}),
          })
        ),
        roles: [...people.map((uid) => role('acme', uid)), role('beta', 'ok'), role('beta', 'capped')],
        sends: [sentRow('capped', null, daysAgo(2), 'member-viewers'), sentRow('before', 'acme', daysAgo(200))],
      };
      const list = async (enabled: string, dryRun: string) => {
        process.env.ACTIVATION_F2_ENABLED = enabled;
        process.env.ACTIVATION_EMAIL_DRY_RUN = dryRun;
        const { runner, mails, sends } = setup(tables);
        const { teams } = await runner.run(ALL, NOW);
        expect(mails()).toEqual([]);
        expect(sends()).toHaveLength(2);
        return teams.map((entry) =>
          entry.recipients.map(({ memberUid, status, reason }) => `${memberUid} ${status} ${reason ?? ''}`.trim())
        );
      };
      const off = await list('false', 'false');
      expect(off).toEqual([
        [
          'ok not-sent disabled',
          'capped skipped cap',
          'optout skipped opted-out',
          'nomail skipped no-email',
          'before skipped cap',
        ],
        ['ok not-sent other-team', 'capped not-sent other-team'],
      ]);
      const dry = await list('true', 'true');
      expect(dry.map((lines) => lines.map((line) => line.replace('ok dry-run', 'ok not-sent disabled')))).toEqual(off);
    });

    it('in a dry run, the default', async () => {
      delete process.env.ACTIVATION_EMAIL_DRY_RUN;
      const { runner, mails, sends } = setup();
      const result = await runner.run(ALL, NOW);
      expect(result.mode).toBe('dry-run');
      expect(result.teams[0].recipients).toEqual([{ memberUid: 'maria', status: 'dry-run' }]);
      expect(mails()).toEqual([]);
      expect(sends()).toEqual([]);
    });
  });

  it('reports a failed send and goes on', async () => {
    const { runner, aws } = setup({
      members: [member('maria'), member('ann')],
      roles: [role('acme', 'maria'), role('acme', 'ann')],
    });
    delete process.env.WEB_API_BASE_URL;
    const broken = await runner.run(ALL, NOW);
    expect(broken.teams[0].recipients).toEqual([
      { memberUid: 'maria', status: 'failed', reason: 'error' },
      { memberUid: 'ann', status: 'failed', reason: 'error' },
    ]);
    process.env.WEB_API_BASE_URL = 'https://api.example.com';
    aws.sendHtmlEmail.mockRejectedValueOnce(new Error('SES down'));
    const result = await runner.run(ALL, NOW);
    expect(result.teams[0].recipients).toEqual([
      { memberUid: 'maria', status: 'failed' },
      { memberUid: 'ann', status: 'sent' },
    ]);
  });

  it('logs every team status and send result with counts', async () => {
    const { runner } = setup({
      teams: [team('acme'), team('beta'), team('hidden', { accessLevel: 'L0' })],
      deals: [{ uid: 'd', vendorTeamUid: 'beta', status: 'ACTIVE' }],
      roles: [role('acme', 'maria'), role('acme', 'ann')],
      members: [member('maria'), member('ann')],
      sends: [sentRow('ann', 'acme', daysAgo(90))],
    });
    await runner.run(ALL, NOW);
    expect(logged).toContain(
      'F2 run (send): 3 teams checked: ran=1, deal-listed=1, not-network-team=1; 2 leads: sent=1, skipped:cap=1'
    );
    expect(logged).toEqual(
      expect.arrayContaining(['F2 lead maria about team acme: sent', 'F2 lead ann about team acme: skipped:cap'])
    );
  });

  describe('renderOnly', () => {
    it('sends nothing and renders every asked team, with the real reason in status', async () => {
      const { runner, mails, sends } = setup({
        teams: [team('acme', { shortDescription: 'Storage' }), team('listed'), team('alone')],
        deals: [{ uid: 'd', vendorTeamUid: 'listed', status: 'ACTIVE' }],
        members: [member('zoe'), member('ann')],
        roles: [role('acme', 'zoe'), role('acme', 'ann'), role('listed', 'zoe')],
      });
      const result = await runner.run({ teamUids: ['acme', 'listed', 'alone', 'nobody'], renderOnly: true }, NOW);
      expect(mails()).toEqual([]);
      expect(sends()).toEqual([]);
      expect(result.mode).toBe('render');
      expect(statuses(result)).toEqual({
        acme: 'ran',
        listed: 'deal-listed',
        alone: 'no-leads',
        nobody: 'unknown-team',
      });
      const [acme, listed, alone, nobody] = result.teams;
      expect(acme.recipients).toEqual([
        { memberUid: 'ann', status: 'rendered' },
        { memberUid: 'zoe', status: 'not-sent' },
      ]);
      expect(acme.email?.html).toContain('Hi ann,');
      expect(acme.email?.html).toContain('acme · Storage. First 12 months.');
      expect(acme.email?.html).toContain('>Unsubscribe</a>');
      expect(acme.email?.text).toContain('Cheers,\nThe LabOS Team');
      const token = /stop\?token=([^&]+)&/.exec(acme.email?.text ?? '')?.[1] ?? '';
      expect(verifyActivationEmailStopToken(decodeURIComponent(token), NOW.getTime())).toEqual(
        expect.objectContaining({ memberUid: 'ann', emailHash: activationEmailHash('ann@example.com') })
      );
      expect(listed.email?.html).toContain('Hi zoe,');
      expect(alone.email?.html).toContain('Hi there,');
      expect(alone.email?.text).toContain('token=preview');
      expect(nobody.email).toBeUndefined();
      expect(AddDealEmailRunResponseSchema.parse(result)).toEqual(result);
    });

    it('renders only the teams that qualify without team uids, also while F2 is off', async () => {
      delete process.env.ACTIVATION_F2_ENABLED;
      const { runner } = setup({
        teams: [team('acme'), team('beta')],
        deals: [{ uid: 'd', vendorTeamUid: 'beta', status: 'ACTIVE' }],
      });
      const result = await runner.run({ ...ALL, renderOnly: true }, NOW);
      expect(result.mode).toBe('render');
      expect(result.teams.map((entry) => [entry.teamUid, Boolean(entry.email)])).toEqual([
        ['acme', true],
        ['beta', false],
      ]);
    });
  });
});
