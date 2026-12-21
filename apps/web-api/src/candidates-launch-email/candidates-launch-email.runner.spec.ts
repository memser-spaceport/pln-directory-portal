jest.mock('fs', () => ({ ...jest.requireActual('fs'), writeFileSync: jest.fn() }));

import { BadRequestException, Logger } from '@nestjs/common';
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
  { uid: 't-acme', name: 'Acme', status: 'ACTIVE', communityAffiliations: [{ title: 'PL Portfolio' }] },
  { uid: 't-beta', name: 'Beta', status: 'ACTIVE', communityAffiliations: [{ title: 'PL Portfolio' }] },
  { uid: 't-out', name: 'Outside', status: 'ACTIVE', communityAffiliations: [] },
  // Deleted (LAB-3728): INACTIVE, with and without the Portfolio affiliation.
  { uid: 't-gone', name: 'Gone', status: 'INACTIVE', communityAffiliations: [{ title: 'PL Portfolio' }] },
  { uid: 't-gone-out', name: 'Gone outside', status: 'INACTIVE', communityAffiliations: [] },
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
    // A copy: a test may delete a team, and the next one must not see it.
    team: TEAMS.map((team) => ({ ...team })),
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
  const audience = new CandidatesLaunchAudienceService(prisma as never);
  const runner = new CandidatesLaunchEmailRunner(audience, activationEmails, aws as never);
  const run = async (options: { dryRun: boolean; memberUids?: string[]; allMembers?: boolean }) => {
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
    audience,
    run,
    mailed: () => aws.sendHtmlEmail.mock.calls.map(([email]) => email.to.join()),
    sends: () => db.all('activationEmailSend').map(({ memberUid, kind }) => `${memberUid}:${kind}`),
  };
}

/** A real run for everyone with the lead mark. */
const ALL = { dryRun: false, allMembers: true } as const;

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
    const response = await run(ALL);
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
      sendUnconfirmed: 0,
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
    await run(ALL);
    expect(mailed()).toEqual(['ann@example.com']);
  });

  it('AC3: a second run sends to nobody and says 0 sent', async () => {
    const { run, mailed, sends } = setup([lead('ann'), lead('bob'), founder('cy')]);
    expect((await run(ALL)).sent).toBe(2);
    const second = await run(ALL);
    expect(second).toMatchObject({
      sent: 0,
      wouldSend: 0,
      skipped: { 'already-sent': 2, 'not-lead': 1 },
      failed: 0,
    });
    expect(mailed()).toHaveLength(2);
    expect(sends()).toHaveLength(2);
    // The dry run says the same.
    expect(await run({ dryRun: true })).toMatchObject({ wouldSend: 0, skipped: { 'already-sent': 2, 'not-lead': 1 } });
  });

  it('never sends twice, however old the first send is', async () => {
    const { run, db, mailed } = setup([lead('ann')]);
    db.all('activationEmailSend').push({ uid: 's', memberUid: 'ann', kind: 'candidates-launch', sentAt: ago(900) });
    expect(statuses(await run(ALL))).toEqual([['ann', 'skipped', 'already-sent']]);
    expect(mailed()).toEqual([]);
  });

  it('two runs at the same time send one email per person', async () => {
    const { run, mailed, sends } = setup([lead('ann'), lead('bob'), lead('cy')]);
    const [one, two] = await Promise.all([run(ALL), run(ALL)]);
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
      expect(await run(ALL)).toMatchObject({ mode: 'env-dry-run', wouldSend: 1, sent: 0 });
      expect(await run({ dryRun: true })).toMatchObject({ mode: 'dry-run' });
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends()).toEqual([]);
    });

    it.each([undefined, 'false', 'true'])(
      'does not depend on the Candidates modal switch (CANDIDATES_LAUNCH_MODAL_ENABLED=%s)',
      async (value) => {
        if (value === undefined) delete process.env.CANDIDATES_LAUNCH_MODAL_ENABLED;
        else process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = value;
        const { run, aws, sends } = setup([lead('ann')]);
        expect(await run(ALL)).toMatchObject({ mode: 'send', audience: 1, sent: 1 });
        expect(aws.sendHtmlEmail).toHaveBeenCalledTimes(1);
        expect(sends()).toHaveLength(1);
      }
    );

    it('is a preview when IS_EMAIL_ENABLED is off: nothing sent, nothing recorded', async () => {
      const { run, aws, sends } = setup([lead('ann')], { emailEnabled: false });
      expect(await run(ALL)).toMatchObject({ mode: 'preview', wouldSend: 1, sent: 0 });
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
      lead('fox', { notificationSetting: { activationEmailsEnabled: false } }),
      lead('fay', { memberApproval: null }),
      lead('gus', { isServiceAccount: true }),
      lead('hal', { deletedAt: ago(1) }),
      { uid: 'ida', roles: [{ role: 'Founder', endDate: ago(1) }] },
    ];
    const { run, mailed } = setup(people);
    // `dee` has a founder title and no lead mark: not-lead comes before every email-only reason.
    const skips = [
      ['dee', 'skipped', 'not-lead'],
      ['ann', '', null],
      ['bob', 'skipped', 'no-email'],
      ['cy', 'skipped', 'no-email'],
      ['eve', '', null],
      ['fox', 'skipped', 'opted-out'],
    ];
    const expected = (status: string) => skips.map(([uid, own, reason]) => [uid, own || status, reason]);
    const dry = await run({ dryRun: true });
    expect(statuses(dry)).toEqual(expected('would-send'));
    expect(dry).toMatchObject({
      audience: 5,
      founderOnly: 1,
      skipped: { 'no-email': 2, 'opted-out': 1, 'not-lead': 1 },
    });
    expect(statuses(await run(ALL))).toEqual(expected('sent'));
    expect(mailed()).toEqual(['ann@example.com', 'eve@example.com']);
  });

  it('goes to a member who got another activation email yesterday, who was here today and edited their profile', async () => {
    const activity = { lastSeenAt: new Date(), profileUpdatedAt: new Date() };
    const { run, db, mailed } = setup([lead('ann', { activity })]);
    db.all('activationEmailSend').push({ uid: 's', memberUid: 'ann', kind: 'team-update', sentAt: ago(1) });
    expect((await run({ dryRun: true })).wouldSend).toBe(1);
    expect((await run(ALL)).sent).toBe(1);
    expect(mailed()).toEqual(['ann@example.com']);
  });

  it('an SES failure does not stop the run or use up the send: a rerun mails only that person', async () => {
    const { run, aws, mailed, sends } = setup([lead('ann'), lead('bob'), lead('cy')]);
    aws.sendHtmlEmail.mockImplementation(async ({ to }) => {
      if (to[0] === 'bob@example.com') throw new Error('Email address is not verified: bob@example.com');
      return { MessageId: 'x' };
    });
    const first = await run(ALL);
    expect(first).toMatchObject({ sent: 2, failed: 1 });
    expect(statuses(first)[1]).toEqual(['bob', 'failed', 'error']);
    expect(sends()).toEqual(['ann:candidates-launch', 'cy:candidates-launch']);

    aws.sendHtmlEmail.mockReset().mockResolvedValue({ MessageId: 'x' });
    expect(await run(ALL)).toMatchObject({ sent: 1, failed: 0, skipped: { 'already-sent': 2 } });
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
    expect(await run(ALL)).toMatchObject({ failed: 1, sent: 1 });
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
      expect(response.recipients[0]).toMatchObject({ founderOnly: true, status: 'skipped', reason: 'not-lead' });
      expect(response).toMatchObject({ audience: 2, founderOnly: 2 });
    });
  });

  describe('only the lead mark gets the email', () => {
    it('does not send to a founder-only person in a full real run, and records nothing for them', async () => {
      const { run, mailed, sends } = setup([lead('ann'), founder('bob', { name: 'Bob' })]);
      const response = await run(ALL);
      expect(mailed()).toEqual(['ann@example.com']);
      expect(sends()).toEqual(['ann:candidates-launch']);
      expect(statuses(response)).toEqual([
        ['bob', 'skipped', 'not-lead'],
        ['ann', 'sent', null],
      ]);
      expect(response).toMatchObject({ audience: 1, founderOnly: 1, sent: 1, skipped: { 'not-lead': 1 } });
      expect(response.recipients[0]).toMatchObject({ founderOnly: true });
    });

    it('does not send to a founder-only person named in memberUids either', async () => {
      const { run, mailed, sends } = setup([lead('ann'), founder('bob')]);
      const response = await run({ dryRun: false, memberUids: ['bob'] });
      expect(mailed()).toEqual([]);
      expect(sends()).toEqual([]);
      expect(statuses(response)).toEqual([['bob', 'skipped', 'not-lead']]);
      // Listed, so not "not in the audience".
      expect(response).toMatchObject({ audience: 0, founderOnly: 1, sent: 0, notInAudience: [] });
    });

    it('does not send to a person whose lead mark was removed after the list was read', async () => {
      const { run, mailed, sends, audience, db } = setup([lead('ann'), lead('bob')]);
      const list = audience.list.bind(audience);
      jest.spyOn(audience, 'list').mockImplementation(async (...args) => {
        const members = await list(...args);
        db.all('teamMemberRole').find((role) => role.memberUid === 'ann')!.teamLead = false;
        return members;
      });
      const response = await run(ALL);
      expect(statuses(response)).toEqual([
        ['ann', 'skipped', 'not-lead'],
        ['bob', 'sent', null],
      ]);
      // Listed with the mark: not founder-only.
      expect(response.recipients[0].founderOnly).toBe(false);
      expect(mailed()).toEqual(['bob@example.com']);
      expect(sends()).toEqual(['bob:candidates-launch']);
    });

    it('leaves out a Rejected access level even with an approved membership, and keeps an empty one', async () => {
      const { run, mailed } = setup([
        lead('ann', { accessLevel: 'Rejected' }),
        lead('bob', { accessLevel: null }),
        lead('cy', { accessLevel: 'L2' }),
      ]);
      const dry = await run({ dryRun: true, memberUids: ['ann', 'bob', 'cy'] });
      expect(dry).toMatchObject({ audience: 2, notInAudience: ['ann'] });
      await run(ALL);
      expect(mailed()).toEqual(['bob@example.com', 'cy@example.com']);
    });
  });

  describe('a deleted team', () => {
    it('is left out of the dry run and of a real run for everyone', async () => {
      const { run, mailed, sends } = setup([
        lead('ann', { roles: [{ team: 't-gone', teamLead: true }] }),
        lead('bob', { roles: [{ team: 't-gone-out', teamLead: true }] }),
        founder('cy', { roles: [{ team: 't-gone', role: 'Founder' }] }),
        lead('dee'),
      ]);
      const dry = await run({ dryRun: true, allMembers: true });
      expect(statuses(dry)).toEqual([['dee', 'would-send', null]]);
      expect(dry).toMatchObject({ audience: 1, founderOnly: 0 });
      const response = await run(ALL);
      expect(statuses(response)).toEqual([['dee', 'sent', null]]);
      expect(mailed()).toEqual(['dee@example.com']);
      expect(sends()).toEqual(['dee:candidates-launch']);
    });

    it('is not in the audience of a person named in memberUids, and nothing is sent', async () => {
      const { run, mailed, sends } = setup([lead('ann', { roles: [{ team: 't-gone', teamLead: true }] }), lead('bob')]);
      const response = await run({ dryRun: false, memberUids: ['ann', 'bob'] });
      expect(response).toMatchObject({ audience: 1, sent: 1, notInAudience: ['ann'] });
      expect(statuses(response)).toEqual([['bob', 'sent', null]]);
      expect(mailed()).toEqual(['bob@example.com']);
      expect(sends()).toEqual(['bob:candidates-launch']);
    });

    it('shows only the live team of a person who leads a deleted one too', async () => {
      const { run } = setup([
        lead('ann', {
          roles: [
            { team: 't-gone', teamLead: true },
            { team: 't-beta', teamLead: true },
          ],
        }),
      ]);
      const response = await run({ dryRun: true, allMembers: true });
      expect(response.recipients[0].teams.map((team) => team.uid)).toEqual(['t-beta']);
    });

    it('is skipped when the team was deleted after the list was read', async () => {
      const { run, mailed, sends, audience, db } = setup([
        lead('ann', { roles: [{ team: 't-acme', teamLead: true }] }),
        lead('bob'),
      ]);
      const list = audience.list.bind(audience);
      jest.spyOn(audience, 'list').mockImplementation(async (...args) => {
        const members = await list(...args);
        db.all('team').find((team) => team.uid === 't-acme')!.status = 'INACTIVE';
        return members;
      });
      const response = await run(ALL);
      // Both lead only t-acme, so both are gone at the gate.
      expect(statuses(response)).toEqual([
        ['ann', 'skipped', 'not-lead'],
        ['bob', 'skipped', 'not-lead'],
      ]);
      expect(mailed()).toEqual([]);
      expect(sends()).toEqual([]);
    });
  });

  describe('the scope of a real run', () => {
    it.each<[string, { memberUids?: string[]; allMembers?: boolean }]>([
      ['neither memberUids nor allMembers', {}],
      ['an undefined memberUids', { memberUids: undefined }],
      ['both', { memberUids: ['ann'], allMembers: true }],
      ['allMembers: false', { allMembers: false }],
    ])('refuses %s, in the send mode and in env-dry-run, before reading anything', async (_label, scope) => {
      for (const dryRunEnv of ['false', 'true']) {
        process.env.ACTIVATION_EMAIL_DRY_RUN = dryRunEnv;
        const { run, aws, audience, sends } = setup([lead('ann')]);
        const list = jest.spyOn(audience, 'list');
        await expect(run({ dryRun: false, ...scope })).rejects.toBeInstanceOf(BadRequestException);
        expect(list).not.toHaveBeenCalled();
        expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
        expect(sends()).toEqual([]);
      }
    });

    it('lets a dry run have no scope, and allMembers or memberUids alone name one', async () => {
      const { run } = setup([lead('ann'), lead('bob')]);
      expect(await run({ dryRun: true })).toMatchObject({ audience: 2 });
      expect(await run({ dryRun: false, memberUids: ['ann'] })).toMatchObject({ sent: 1 });
      expect(await run(ALL)).toMatchObject({ sent: 1, skipped: { 'already-sent': 1 } });
    });
  });

  describe('when SES does not answer', () => {
    const sesError = (fields: Record<string, unknown>) => Object.assign(new Error('SES'), fields);
    const networking = (originalCode: string) =>
      sesError({
        code: 'NetworkingError',
        originalError: Object.assign(new Error(originalCode), { code: originalCode }),
      });

    it.each<[string, Error]>([
      ['a 500', sesError({ statusCode: 500, code: 'InternalFailure' })],
      ['a 503', sesError({ statusCode: 503, code: 'ServiceUnavailable' })],
      ['a timeout', sesError({ code: 'TimeoutError' })],
      ['a lost connection', networking('ECONNRESET')],
      ['a bare ECONNRESET', sesError({ code: 'ECONNRESET' })],
    ])('keeps the claim and says send-unconfirmed after %s', async (_label, error) => {
      const { run, aws, mailed, sends } = setup([lead('ann')]);
      aws.sendHtmlEmail.mockRejectedValue(error);
      const first = await run(ALL);
      expect(statuses(first)).toEqual([['ann', 'failed', 'send-unconfirmed']]);
      expect(first).toMatchObject({ sent: 0, failed: 1, sendUnconfirmed: 1 });
      expect(aws.sendHtmlEmail).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0 }));
      expect(sends()).toEqual(['ann:candidates-launch']);

      // A rerun never sends them a second email; an admin checks SES and deletes the row.
      aws.sendHtmlEmail.mockReset().mockResolvedValue({ MessageId: 'x' });
      expect(statuses(await run(ALL))).toEqual([['ann', 'skipped', 'already-sent']]);
      expect(mailed()).toEqual([]);
      expect(logs.join('\n')).toContain('SES may have sent it; claim');
      expect(logs.join('\n')).not.toContain('@example.com');
    });

    it.each<[string, Error]>([
      ['a 400', sesError({ statusCode: 400, code: 'MessageRejected' })],
      ['a 403', sesError({ statusCode: 403, code: 'InvalidClientTokenId' })],
      ['throttling', sesError({ statusCode: 400, code: 'Throttling' })],
      ['a 429', sesError({ statusCode: 429, code: 'TooManyRequestsException' })],
      ['a refused connection', networking('ECONNREFUSED')],
      ['a bare ECONNREFUSED', sesError({ code: 'ECONNREFUSED' })],
      ['an unknown host', networking('ENOTFOUND')],
      ['a failed lookup, try again', networking('EAI_AGAIN')],
      ['no route to the host', networking('EHOSTUNREACH')],
      ['no route to the network', networking('ENETUNREACH')],
      ['an unknown host', sesError({ code: 'UnknownEndpoint', originalError: { syscall: 'getaddrinfo' } })],
      ['no credentials', sesError({ code: 'CredentialsError' })],
      ['a plain error', new Error('boom')],
    ])('releases the claim and says error after %s: a rerun sends', async (_label, error) => {
      const { run, aws, mailed, sends } = setup([lead('ann')]);
      aws.sendHtmlEmail.mockRejectedValueOnce(error);
      const first = await run(ALL);
      expect(statuses(first)).toEqual([['ann', 'failed', 'error']]);
      expect(first).toMatchObject({ failed: 1, sendUnconfirmed: 0 });
      expect(sends()).toEqual([]);

      expect(await run(ALL)).toMatchObject({ sent: 1, failed: 0 });
      // The call that failed, then the rerun's.
      expect(mailed()).toEqual(['ann@example.com', 'ann@example.com']);
      expect(sends()).toEqual(['ann:candidates-launch']);
    });
  });

  it('logs each result as it happens and a summary with the founderOnly total, without addresses', async () => {
    const { run, aws } = setup([founder('ann'), lead('bob'), lead('cy')]);
    aws.sendHtmlEmail.mockImplementation(async ({ to }) => {
      // The first result is in the log before the next email goes out.
      if (to[0] === 'cy@example.com') expect(logs).toContain('candidates-launch (send) member bob: sent');
      return { MessageId: 'x' };
    });
    await run(ALL);
    expect(logs).toContain('candidates-launch (send) member ann: skipped:not-lead');
    expect(logs).toContain('candidates-launch (send) member cy: sent');
    expect(logs[logs.length - 1]).toBe(
      'candidates-launch run mode=send audience=2 founderOnly=1 wouldSend=0 sent=2 skipped={"not-lead":1} failed=0 sendUnconfirmed=0 notInAudience=0'
    );
    expect(logs.join('\n')).not.toContain('@');
  });

  it('sends the launch email with the activation footer and stop headers, and no copy to LabOS', async () => {
    process.env.LABOS_EMAIL = 'labos@example.com';
    const { run, aws, analytics } = setup([lead('ann', { name: 'Ann Lee' })]);
    await run(ALL);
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
