jest.mock('fs', () => ({ ...jest.requireActual('fs'), writeFileSync: jest.fn() }));

import { Logger } from '@nestjs/common';
import { CandidatesLaunchEmailRunResponseSchema } from 'libs/contracts/src/schema/candidates-launch-email';
import { ActivationEmailService } from '../activation-emails/activation-email.service';
import { CandidatesLaunchAudienceService } from '../candidate-pool/candidates-launch-audience.service';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { CandidatesLaunchEmailRunner } from './candidates-launch-email.runner';

/** LAB-3728: the run, over in-memory rows, with the real audience rule and the real `ActivationEmailService`. */

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

type Role = { team?: string; teamLead?: boolean; role?: string | null; endDate?: Date | null };
type Person = { uid: string; name?: string; roles: Role[] } & Record<string, unknown>;

const TEAMS = [
  { uid: 't-acme', name: 'Acme', communityAffiliations: [{ title: 'PL Portfolio' }] },
  { uid: 't-beta', name: 'Beta', communityAffiliations: [{ title: 'PL Portfolio' }] },
  { uid: 't-out', name: 'Outside', communityAffiliations: [] },
];

function setup(people: Person[], opts: { emailEnabled?: boolean } = {}) {
  const db = new InMemoryPrisma({
    member: people.map(({ roles: _roles, ...person }) => ({
      name: person.uid,
      email: `${person.uid}@example.com`,
      hasInactiveEmail: false,
      deletedAt: null,
      memberApproval: { state: 'APPROVED' },
      ...person,
    })),
    team: TEAMS,
    teamMemberRole: people.flatMap(({ uid, roles }) =>
      roles.map(({ team = 't-acme', ...role }) => ({
        memberUid: uid,
        teamUid: team,
        teamLead: false,
        role: null,
        endDate: null,
        ...role,
      }))
    ),
    activationEmailSend: [],
  });
  const client = db.client();
  // The advisory lock of the real database: one transaction per member at a time.
  const locks = new Map<string, Promise<void>>();
  const prisma = {
    ...client,
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const held: Array<() => void> = [];
      const $queryRaw = async (_sql: TemplateStringsArray, key: string) => {
        while (locks.has(key)) await locks.get(key);
        let release!: () => void;
        locks.set(key, new Promise<void>((resolve) => (release = resolve)));
        held.push(() => {
          locks.delete(key);
          release();
        });
        return [];
      };
      try {
        return await run({ ...client, $queryRaw });
      } finally {
        held.forEach((unlock) => unlock());
      }
    },
  };
  const aws = {
    isEmailServiceEnabled: jest.fn(() => opts.emailEnabled ?? true),
    sendHtmlEmail: jest.fn(async (_email: { to: string[] }) => ({ MessageId: 'x' })),
  };
  const analytics = { trackEvent: jest.fn(async () => undefined) };
  const activationEmails = new ActivationEmailService(prisma as never, aws as never, analytics as never);
  const runner = new CandidatesLaunchEmailRunner(
    new CandidatesLaunchAudienceService(prisma as never),
    activationEmails,
    aws as never
  );
  const run = async (options: { dryRun: boolean; memberUids?: string[] }) => {
    const response = await runner.run(options);
    expect(CandidatesLaunchEmailRunResponseSchema.strict().parse(response)).toEqual(response);
    expect(JSON.stringify(response)).not.toContain('@');
    return response;
  };
  return {
    db,
    aws,
    analytics,
    activationEmails,
    run,
    mailed: () => aws.sendHtmlEmail.mock.calls.map(([email]) => email.to.join()),
    sends: () => db.all('activationEmailSend').map(({ memberUid, kind }) => `${memberUid}:${kind}`),
  };
}

const lead = (uid: string, extra: Record<string, unknown> = {}): Person => ({
  uid,
  roles: [{ teamLead: true }],
  ...extra,
});
const founder = (uid: string, extra: Record<string, unknown> = {}): Person => ({
  uid,
  roles: [{ role: 'Founder' }],
  ...extra,
});
const statuses = (response: { recipients: Array<{ memberUid: string; status: string; reason: string | null }> }) =>
  response.recipients.map(({ memberUid, status, reason }) => [memberUid, status, reason]);

describe('CandidatesLaunchEmailRunner (LAB-3728)', () => {
  const env = { ...process.env };
  let logs: string[];
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.WEB_API_BASE_URL = 'https://api.example.com';
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'activation-secret';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((message: unknown) => void logs.push(String(message)));
    }
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...env };
  });

  it('AC1: a lead of two Portfolio teams who is also a founder gets exactly one email', async () => {
    const { run, mailed, sends } = setup([
      {
        uid: 'maya',
        name: 'Maya Chen',
        roles: [
          { teamLead: true, role: 'Founder' },
          { team: 't-beta', teamLead: true, role: 'Co-founder' },
        ],
      },
    ]);
    const response = await run({ dryRun: false });
    expect(mailed()).toEqual(['maya@example.com']);
    expect(sends()).toEqual(['maya:candidates-launch']);
    expect(response).toEqual({
      mode: 'send',
      audience: 1,
      founderOnly: 0,
      wouldSend: 0,
      sent: 1,
      skipped: {},
      failed: 0,
      notInAudience: [],
      recipients: [
        {
          memberUid: 'maya',
          name: 'Maya Chen',
          teams: [
            { uid: 't-acme', name: 'Acme', reasons: ['lead', 'founder'], role: 'Founder' },
            { uid: 't-beta', name: 'Beta', reasons: ['lead', 'founder'], role: 'Co-founder' },
          ],
          founderOnly: false,
          status: 'sent',
          reason: null,
        },
      ],
    });
  });

  it('AC2: a Portfolio member with no lead mark and no founder title is not mailed and not in the dry run', async () => {
    const { run, mailed } = setup([lead('ann'), { uid: 'bob', roles: [{ role: 'Engineer' }] }]);
    expect(statuses(await run({ dryRun: true }))).toEqual([['ann', 'would-send', null]]);
    await run({ dryRun: false });
    expect(mailed()).toEqual(['ann@example.com']);
  });

  it('AC3: a second run sends to nobody and says 0 sent', async () => {
    const { run, mailed, sends } = setup([lead('ann'), founder('bob')]);
    expect((await run({ dryRun: false })).sent).toBe(2);
    const second = await run({ dryRun: false });
    expect(second).toMatchObject({ sent: 0, wouldSend: 0, skipped: { 'already-sent': 2 }, failed: 0 });
    expect(mailed()).toHaveLength(2);
    expect(sends()).toHaveLength(2);
    // The dry run says the same.
    expect(await run({ dryRun: true })).toMatchObject({ wouldSend: 0, skipped: { 'already-sent': 2 } });
  });

  it('never sends twice, however old the first send is', async () => {
    const { run, db, mailed } = setup([lead('ann')]);
    db.all('activationEmailSend').push({ uid: 's', memberUid: 'ann', kind: 'candidates-launch', sentAt: ago(900) });
    expect(statuses(await run({ dryRun: false }))).toEqual([['ann', 'skipped', 'already-sent']]);
    expect(mailed()).toEqual([]);
  });

  it('two runs at the same time send one email per person', async () => {
    const { run, mailed, sends } = setup([lead('ann'), lead('bob'), founder('cy')]);
    const [one, two] = await Promise.all([run({ dryRun: false }), run({ dryRun: false })]);
    expect(mailed().sort()).toEqual(['ann@example.com', 'bob@example.com', 'cy@example.com']);
    expect(sends()).toHaveLength(3);
    expect(one.sent + two.sent).toBe(3);
    expect((one.skipped['already-sent'] ?? 0) + (two.skipped['already-sent'] ?? 0)).toBe(3);
  });

  describe('modes', () => {
    it('AC4: a dry run sends nothing, records nothing and never calls the send, also where sending is on', async () => {
      const { run, aws, sends, activationEmails } = setup([lead('ann')]);
      const send = jest.spyOn(activationEmails, 'send');
      expect(await run({ dryRun: true })).toMatchObject({ mode: 'dry-run', audience: 1, wouldSend: 1, sent: 0 });
      expect(send).not.toHaveBeenCalled();
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends()).toEqual([]);
    });

    it.each([undefined, 'true'])('is env-dry-run when ACTIVATION_EMAIL_DRY_RUN is %s', async (value) => {
      if (value === undefined) delete process.env.ACTIVATION_EMAIL_DRY_RUN;
      else process.env.ACTIVATION_EMAIL_DRY_RUN = value;
      const { run, aws, sends } = setup([lead('ann')]);
      expect(await run({ dryRun: false })).toMatchObject({ mode: 'env-dry-run', wouldSend: 1, sent: 0 });
      expect(await run({ dryRun: true })).toMatchObject({ mode: 'dry-run' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends()).toEqual([]);
    });

    it('is a preview when IS_EMAIL_ENABLED is off: nothing sent, nothing recorded', async () => {
      const { run, aws, sends } = setup([lead('ann')], { emailEnabled: false });
      expect(await run({ dryRun: false })).toMatchObject({ mode: 'preview', wouldSend: 1, sent: 0 });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends()).toEqual([]);
    });
  });

  it('skips in the dry run exactly whom a real run skips, and keeps them in the list', async () => {
    const people = [
      lead('ann'),
      lead('bob', { email: null }),
      lead('cy', { hasInactiveEmail: true }),
      founder('dee', { notificationSetting: { activationEmailsEnabled: false } }),
      lead('eve', { notificationSetting: { activationEmailsEnabled: true } }),
      lead('fay', { memberApproval: null }),
      lead('gus', { isServiceAccount: true }),
      lead('hal', { deletedAt: ago(1) }),
      { uid: 'ida', roles: [{ role: 'Founder', endDate: ago(1) }] },
    ];
    const { run, mailed } = setup(people);
    const skips = [
      ['dee', 'skipped', 'opted-out'],
      ['ann', '', null],
      ['bob', 'skipped', 'no-email'],
      ['cy', 'skipped', 'no-email'],
      ['eve', '', null],
    ];
    const expected = (status: string) => skips.map(([uid, own, reason]) => [uid, own || status, reason]);
    const dry = await run({ dryRun: true });
    expect(statuses(dry)).toEqual(expected('would-send'));
    expect(dry).toMatchObject({ audience: 5, founderOnly: 1, skipped: { 'no-email': 2, 'opted-out': 1 } });
    expect(statuses(await run({ dryRun: false }))).toEqual(expected('sent'));
    expect(mailed()).toEqual(['ann@example.com', 'eve@example.com']);
  });

  it('goes to a member who got another activation email yesterday, who was here today and edited their profile', async () => {
    const activity = { lastSeenAt: new Date(), profileUpdatedAt: new Date() };
    const { run, db, mailed } = setup([lead('ann', { activity })]);
    db.all('activationEmailSend').push({ uid: 's', memberUid: 'ann', kind: 'team-update', sentAt: ago(1) });
    expect((await run({ dryRun: true })).wouldSend).toBe(1);
    expect((await run({ dryRun: false })).sent).toBe(1);
    expect(mailed()).toEqual(['ann@example.com']);
  });

  it('an SES failure does not stop the run or use up the send: a rerun mails only that person', async () => {
    const { run, aws, mailed, sends } = setup([lead('ann'), lead('bob'), lead('cy')]);
    aws.sendHtmlEmail.mockImplementation(async ({ to }) => {
      if (to[0] === 'bob@example.com') throw new Error('Email address is not verified: bob@example.com');
      return { MessageId: 'x' };
    });
    const first = await run({ dryRun: false });
    expect(first).toMatchObject({ sent: 2, failed: 1 });
    expect(statuses(first)[1]).toEqual(['bob', 'failed', 'error']);
    expect(sends()).toEqual(['ann:candidates-launch', 'cy:candidates-launch']);

    aws.sendHtmlEmail.mockReset().mockResolvedValue({ MessageId: 'x' });
    expect(await run({ dryRun: false })).toMatchObject({ sent: 1, failed: 0, skipped: { 'already-sent': 2 } });
    expect(mailed()).toEqual(['bob@example.com']);
    expect(logs.join('\n')).not.toContain('@example.com');
  });

  it('a thrown error for one person does not stop the run, in a dry run too', async () => {
    const { run, activationEmails, mailed } = setup([lead('ann'), lead('bob')]);
    const { skipReason, send } = activationEmails;
    jest.spyOn(activationEmails, 'skipReason').mockImplementation(async (input) => {
      if (input.memberUid === 'ann') throw new Error('db down for ann@example.com');
      return skipReason.call(activationEmails, input);
    });
    jest.spyOn(activationEmails, 'send').mockImplementation(async (input) => {
      if (input.memberUid === 'ann') throw new Error('db down for ann@example.com');
      return send.call(activationEmails, input);
    });
    expect(await run({ dryRun: true })).toMatchObject({ failed: 1, wouldSend: 1 });
    expect(await run({ dryRun: false })).toMatchObject({ failed: 1, sent: 1 });
    expect(mailed()).toEqual(['bob@example.com']);
    expect(logs.join('\n')).toContain('db down for [email]');
  });

  it('a test run goes only to the named members of the audience and reports the others', async () => {
    const { run, mailed } = setup([lead('ann'), lead('bob'), { uid: 'cy', roles: [{ role: 'Engineer' }] }]);
    const options = { memberUids: ['cy', 'bob', 'nobody', 'bob'] };
    const dry = await run({ dryRun: true, ...options });
    expect(dry).toMatchObject({ audience: 1, wouldSend: 1, notInAudience: ['cy', 'nobody'] });
    expect(statuses(await run({ dryRun: false, ...options }))).toEqual([['bob', 'sent', null]]);
    expect(mailed()).toEqual(['bob@example.com']);
  });

  describe('founderOnly', () => {
    const founderOnly = async (roles: Role[]) => {
      const response = await setup([{ uid: 'm', roles }]).run({ dryRun: true });
      expect(response.founderOnly).toBe(response.recipients[0].founderOnly ? 1 : 0);
      return response.recipients[0].founderOnly;
    };

    it.each<[string, Role[], boolean]>([
      ['a founder with no lead mark', [{ role: 'Founder' }], true],
      ['a founder of two teams with no lead mark', [{ role: 'Founder' }, { team: 't-beta', role: 'Founder' }], true],
      ['a lead', [{ teamLead: true }], false],
      ['a founder with the lead mark on the same team', [{ teamLead: true, role: 'Founder' }], false],
      ['a founder on one team and a lead on another', [{ role: 'Founder' }, { team: 't-beta', teamLead: true }], false],
      [
        'a founder whose lead role has ended',
        [{ role: 'Founder' }, { team: 't-beta', teamLead: true, endDate: ago(1) }],
        true,
      ],
      [
        'a founder who leads a team that is not selected',
        [{ role: 'Founder' }, { team: 't-out', teamLead: true }],
        true,
      ],
    ])('%s: %#', async (_label, roles, expected) => {
      await expect(founderOnly(roles)).resolves.toBe(expected);
    });

    it('turns false once an admin sets the lead mark', async () => {
      const { run, db } = setup([founder('maya')]);
      expect(await run({ dryRun: true })).toMatchObject({ founderOnly: 1, recipients: [{ founderOnly: true }] });
      db.all('teamMemberRole')[0].teamLead = true;
      expect(await run({ dryRun: true })).toMatchObject({ founderOnly: 0, recipients: [{ founderOnly: false }] });
    });

    it('come first, then the rest, each by name', async () => {
      const { run } = setup([
        lead('1', { name: 'Ann' }),
        founder('2', { name: 'Zoe' }),
        lead('3', { name: 'Abe' }),
        founder('4', { name: 'Bob', email: null }),
      ]);
      const response = await run({ dryRun: true });
      expect(response.recipients.map(({ name }) => name)).toEqual(['Bob', 'Zoe', 'Abe', 'Ann']);
      expect(response.recipients[0]).toMatchObject({ founderOnly: true, status: 'skipped', reason: 'no-email' });
      expect(response.founderOnly).toBe(2);
    });
  });

  it('logs each result as it happens and a summary with the founderOnly total, without addresses', async () => {
    const { run, aws } = setup([founder('ann'), lead('bob')]);
    aws.sendHtmlEmail.mockImplementation(async ({ to }) => {
      // The first result is in the log before the second email goes out.
      if (to[0] === 'bob@example.com') expect(logs).toContain('candidates-launch (send) member ann: sent');
      return { MessageId: 'x' };
    });
    await run({ dryRun: false });
    expect(logs).toContain('candidates-launch (send) member bob: sent');
    expect(logs[logs.length - 1]).toBe(
      'candidates-launch run mode=send audience=2 founderOnly=1 wouldSend=0 sent=2 skipped={} failed=0 notInAudience=0'
    );
    expect(logs.join('\n')).not.toContain('@');
  });

  it('sends the launch email with the activation footer and stop headers, and no copy to LabOS', async () => {
    process.env.LABOS_EMAIL = 'labos@example.com';
    const { run, aws, analytics } = setup([lead('ann', { name: 'Ann Lee' })]);
    await run({ dryRun: false });
    const email = aws.sendHtmlEmail.mock.calls[0][0] as unknown as Record<string, any>;
    expect(email).toMatchObject({ to: ['ann@example.com'], bcc: [], subject: 'Find candidates for your roles' });
    expect(email.html).toContain('Hi Ann,');
    expect(email.html).toContain('>Manage preferences</a>');
    expect(email.html).toContain('>Unsubscribe</a>');
    // The phone picture needs the shell's opt-in CSS.
    expect(email.html).toContain('.email-phone-only { display: block !important; max-height: none !important; }');
    expect(email.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(analytics.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ distinctId: 'ann', properties: { kind: 'candidates-launch', teamUid: null } })
    );
  });
});
