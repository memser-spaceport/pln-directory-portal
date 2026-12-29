jest.mock('fs', () => ({ ...jest.requireActual('fs'), writeFileSync: jest.fn() }));
jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));

import { BadRequestException, Logger } from '@nestjs/common';
import { HIDDEN_JOB_OPENING_STATUSES } from '../job-openings/job-openings-query.service';
import { CandidatesLaunchEmailRunResponseSchema } from 'libs/contracts/src/schema/candidates-launch-email';
import { ActivationEmailService } from '../activation-emails/activation-email.service';
import { CandidatesLaunchAudienceService } from '../candidate-pool/candidates-launch-audience.service';
import { CandidatePoolService } from '../candidate-pool/candidate-pool.service';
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

type Opening = { teamUid: string | null } & Record<string, unknown>;
/** An open role of a team; `fields` break one condition at a time. */
const opening = (teamUid: string | null, fields: Record<string, unknown> = {}): Opening => ({
  teamUid,
  status: 'NEW',
  publishedAt: ago(3),
  inactiveAt: null,
  boardGroup: null,
  roleTitle: 'Designer',
  ...fields,
});

/** A person on the Candidates page. They have no email address here, so they are never a recipient. */
const candidate = (uid: string, fields: Record<string, unknown> = {}) => ({
  uid,
  name: uid,
  email: null,
  deletedAt: null,
  bio: null,
  aboutYou: null,
  role: null,
  currentCompany: null,
  createdAt: ago(5),
  jobSearchStatus: null,
  linkedinHandler: null,
  githubHandler: null,
  customSkills: [],
  image: null,
  location: null,
  skills: [],
  experiences: [],
  cvImport: null,
  memberApproval: { state: 'APPROVED' },
  policyAssignmentsV2: [{ uid: 'pa', policy: { code: 'job_aspirant' } }],
  ...fields,
});

function setup(
  people: Person[],
  opts: { emailEnabled?: boolean; openings?: Opening[]; candidates?: ReturnType<typeof candidate>[] } = {}
) {
  const db = new InMemoryPrisma({
    member: [
      ...people.map(({ roles: _roles, ...person }) => ({
        ...candidate(person.uid, { policyAssignmentsV2: [] }),
        email: `${person.uid}@example.com`,
        hasInactiveEmail: false,
        ...person,
      })),
      ...(opts.candidates ?? []),
    ],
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
    jobOpening: (opts.openings ?? []).map((row, i) => ({ uid: `job-${i}`, ...row })),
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
  const pool = new CandidatePoolService(prisma as never, {} as never, aws as never, audience, {} as never);
  const runner = new CandidatesLaunchEmailRunner(audience, pool, activationEmails, aws as never);
  const run = async (options: { dryRun: boolean; memberUids?: string[]; allMembers?: boolean }) => {
    const response = await runner.run(options);
    expect(CandidatesLaunchEmailRunResponseSchema.strict().parse(response)).toEqual(response);
    expect(JSON.stringify(response)).not.toContain('@');
    // The variants add up in every run of this file.
    const { variants, wouldSend, sent } = response;
    expect(variants['one-team'] + variants['several-teams'] + variants['no-open-roles']).toBe(wouldSend + sent);
    // So do the totals: the audience, and the listed people the rule leaves out.
    const { skipped, audience: total, failed, recipients } = response;
    const { 'job-aspirant': aspirants = 0, ...others } = skipped;
    expect(total + aspirants).toBe(recipients.length);
    expect(wouldSend + sent + failed + Object.values(others).reduce((sum, n) => sum + n, 0)).toBe(total);
    return response;
  };
  return {
    db,
    aws,
    analytics,
    activationEmails,
    audience,
    pool,
    run,
    mailed: () => aws.sendHtmlEmail.mock.calls.map(([email]) => email.to.join()),
    sends: () => db.all('activationEmailSend').map(({ memberUid, kind }) => `${memberUid}:${kind}`),
  };
}

/** A real run for everyone in the audience. */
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
const recruiter = (uid: string, extra: Record<string, unknown> = {}): Person => ({
  uid,
  roles: [{ role: 'Head of Talent' }],
  ...extra,
});
/** The Job Aspirant policy (LAB-3743). */
const ASPIRANT = { policyAssignmentsV2: [{ uid: 'pa', policy: { code: 'job_aspirant' } }] };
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
      reasons: { lead: 1, founder: 1, recruiter: 0 },
      wouldSend: 0,
      sent: 1,
      skipped: {},
      failed: 0,
      sendUnconfirmed: 0,
      variants: { 'one-team': 0, 'several-teams': 0, 'no-open-roles': 1 },
      notInAudience: [],
      recipients: [
        {
          memberUid: 'maya',
          name: 'Maya Chen',
          teams: [
            { uid: 't-acme', name: 'Acme', reasons: ['lead', 'founder'], role: 'Founder' },
            { uid: 't-beta', name: 'Beta', reasons: ['lead', 'founder'], role: 'Co-founder' },
          ],
          variant: 'no-open-roles',
          status: 'sent',
          reason: null,
        },
      ],
    });
  });

  it('AC2: a Portfolio member with no lead mark and no founder or recruiting title is not mailed and not in the dry run', async () => {
    const { run, mailed } = setup([lead('ann'), { uid: 'bob', roles: [{ role: 'Engineer' }] }]);
    expect(statuses(await run({ dryRun: true }))).toEqual([['ann', 'would-send', null]]);
    await run(ALL);
    expect(mailed()).toEqual(['ann@example.com']);
  });

  it('AC3: a second run sends to nobody and says 0 sent', async () => {
    const { run, mailed, sends } = setup([lead('ann'), lead('bob'), founder('cy')]);
    expect((await run(ALL)).sent).toBe(2);
    const second = await run(ALL);
    expect(second).toMatchObject({ sent: 0, wouldSend: 0, skipped: { 'already-sent': 2 }, failed: 0 });
    expect(mailed()).toHaveLength(2);
    expect(sends()).toHaveLength(2);
    // The dry run says the same.
    expect(await run({ dryRun: true })).toMatchObject({ wouldSend: 0, skipped: { 'already-sent': 2 } });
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
    const skips = [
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
      reasons: { lead: 5, founder: 0, recruiter: 0 },
      skipped: { 'no-email': 2, 'opted-out': 1 },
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

  describe('the lead mark, with or without a founder or recruiting title (LAB-3743)', () => {
    it('sends to those with the mark, says why, and counts the reasons over the audience', async () => {
      const { run, mailed, sends } = setup([
        lead('ann'),
        founder('bob'),
        recruiter('cy'),
        { uid: 'dee', roles: [{ teamLead: true, role: 'Founder, Hiring' }] },
        founder('eve', ASPIRANT),
        { uid: 'fox', roles: [{ role: 'Engineer' }] },
      ]);
      const totals = { audience: 2, reasons: { lead: 2, founder: 1, recruiter: 1 }, skipped: {} };
      const dry = await run({ dryRun: true });
      expect(dry).toMatchObject({ ...totals, wouldSend: 2 });
      expect(dry.recipients.map(({ memberUid, teams }) => [memberUid, teams[0].reasons, teams[0].role])).toEqual([
        ['ann', ['lead'], null],
        ['dee', ['lead', 'founder', 'recruiter'], 'Founder, Hiring'],
      ]);
      expect(await run(ALL)).toMatchObject({ ...totals, sent: 2 });
      expect(mailed()).toEqual(['ann', 'dee'].map((uid) => `${uid}@example.com`));
      expect(sends()).toHaveLength(2);
    });

    it('does not send to a founder named in memberUids', async () => {
      const { run, mailed } = setup([lead('ann'), founder('bob')]);
      expect(await run({ dryRun: false, memberUids: ['bob'] })).toMatchObject({ audience: 0, sent: 0 });
      expect(mailed()).toEqual([]);
    });

    it('sends to a flagged recruiter, and not to a flagged Job Aspirant', async () => {
      const { run, mailed, sends } = setup([
        recruiter('cy', { canViewCandidates: true }),
        recruiter('eve', { canViewCandidates: true, ...ASPIRANT }),
        recruiter('fox'),
      ]);
      const dry = await run({ dryRun: true });
      expect(dry).toMatchObject({
        audience: 1,
        wouldSend: 1,
        reasons: { lead: 0, founder: 0, recruiter: 1 },
        skipped: { 'job-aspirant': 1 },
      });
      expect(dry.recipients.map(({ memberUid, teams }) => [memberUid, teams[0]?.reasons, teams[0]?.role])).toEqual([
        ['eve', ['recruiter'], 'Head of Talent'],
        ['cy', ['recruiter'], 'Head of Talent'],
      ]);
      expect(await run(ALL)).toMatchObject({ audience: 1, sent: 1 });
      expect(mailed()).toEqual(['cy@example.com']);
      expect(sends()).toHaveLength(1);
    });

    it('does not send when the Candidates flag is cleared after the list was read', async () => {
      const { run, audience, db } = setup([recruiter('cy', { canViewCandidates: true })]);
      const list = audience.list.bind(audience);
      jest.spyOn(audience, 'list').mockImplementation(async (...args) => {
        const members = await list(...args);
        const flagged = db.all('member').find((member) => member.uid === 'cy');
        if (flagged) flagged.canViewCandidates = false;
        return members;
      });
      expect(statuses(await run(ALL))).toEqual([['cy', 'skipped', 'left-audience']]);
    });

    it('title roles on two teams send nothing without the lead mark', async () => {
      const { run, mailed, sends } = setup([
        {
          uid: 'maya',
          roles: [{ role: 'Founder' }, { team: 't-beta', role: 'Co-founder' }, { team: 't-beta', role: 'Recruiter' }],
        },
      ]);
      const response = await run(ALL);
      expect(response).toMatchObject({ audience: 0, sent: 0, reasons: { lead: 0, founder: 0, recruiter: 0 } });
      expect(response.recipients).toHaveLength(0);
      expect(mailed()).toEqual([]);
      expect(sends()).toEqual([]);
    });

    it('lists the Job Aspirants first, then the rest, each by name', async () => {
      const { run } = setup([
        lead('1', { name: 'Ann' }),
        founder('2', { name: 'Zoe' }),
        lead('3', { name: 'Abe' }),
        lead('5', { name: 'Yan', ...ASPIRANT }),
        founder('6', { name: 'Cam', ...ASPIRANT }),
        recruiter('7', { name: 'Kim' }),
      ]);
      const response = await run({ dryRun: true });
      expect(response.recipients.map(({ name }) => name)).toEqual(['Yan', 'Abe', 'Ann']);
      expect(response).toMatchObject({ audience: 2, skipped: { 'job-aspirant': 1 } });
    });

    it('does not send to a founder whose lead mark was removed after the list was read', async () => {
      const { run, audience, db } = setup([{ uid: 'ann', roles: [{ teamLead: true, role: 'Founder' }] }]);
      const list = audience.list.bind(audience);
      jest.spyOn(audience, 'list').mockImplementation(async (...args) => {
        const members = await list(...args);
        db.all('teamMemberRole')[0].teamLead = false;
        return members;
      });
      expect(statuses(await run(ALL))).toEqual([['ann', 'skipped', 'left-audience']]);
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
        ['ann', 'skipped', 'left-audience'],
        ['bob', 'sent', null],
      ]);
      expect(response).toMatchObject({ audience: 2 });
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

  describe('a Job Aspirant (LAB-3743)', () => {
    it('is listed with why they qualify and why they are skipped; a title without the mark is not listed', async () => {
      const { run } = setup([
        lead('ann', { ...ASPIRANT, roles: [{ teamLead: true, role: 'CTO' }] }),
        founder('bob', ASPIRANT),
        recruiter('cy'),
        lead('dee', { policyAssignmentsV2: [] }),
      ]);
      const response = await run({ dryRun: true });
      const row = (memberUid: string, reasons: string[], role: string | null, rest: Record<string, unknown>) => ({
        memberUid,
        name: memberUid,
        teams: [{ uid: 't-acme', name: 'Acme', reasons, role }],
        ...rest,
      });
      const out = (reason: string) => ({ variant: null, status: 'skipped', reason });
      expect(response.recipients).toEqual([
        row('ann', ['lead'], 'CTO', out('job-aspirant')),
        row('dee', ['lead'], null, { variant: 'no-open-roles', status: 'would-send', reason: null }),
      ]);
      expect(response).toMatchObject({
        audience: 1,
        reasons: { lead: 1, founder: 0, recruiter: 0 },
        wouldSend: 1,
        skipped: { 'job-aspirant': 1 },
        variants: { 'no-open-roles': 1 },
      });
    });

    it('gets nothing in a real run, for everyone or named in memberUids', async () => {
      const { run, mailed, sends } = setup([lead('ann', ASPIRANT), founder('bob', ASPIRANT), lead('cy')]);
      const named = await run({ dryRun: false, memberUids: ['ann', 'bob'] });
      expect(statuses(named)).toEqual([
        ['ann', 'skipped', 'job-aspirant'],
      ]);
      expect(named.notInAudience).toEqual(['bob']);
      await run(ALL);
      expect(mailed()).toEqual(['cy@example.com']);
      expect(sends()).toEqual(['cy:candidates-launch']);
    });

    it('is skipped when they became one after the list was read', async () => {
      const { run, mailed, audience, db } = setup([lead('ann')]);
      const list = audience.list.bind(audience);
      jest.spyOn(audience, 'list').mockImplementation(async (...args) => {
        const members = await list(...args);
        Object.assign(db.all('member')[0], ASPIRANT);
        return members;
      });
      expect(statuses(await run(ALL))).toEqual([['ann', 'skipped', 'left-audience']]);
      expect(mailed()).toEqual([]);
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
      expect(dry).toMatchObject({ audience: 1, skipped: {} });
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
        ['ann', 'skipped', 'left-audience'],
        ['bob', 'skipped', 'left-audience'],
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

  describe('why the reader gets it (LAB-3738)', () => {
    const JOB_BOARD = 'on the Job Board (https://ui.example.com/jobs).';
    const ONE = `since your team shows open roles ${JOB_BOARD}`;
    const ONE_OF = `since one of your teams shows open roles ${JOB_BOARD}`;
    const NONE = 'because you are on a team in the PL Portfolio. See the Job Board (https://ui.example.com/jobs).';
    const FITS_ALL = candidate('lena', { bio: 'Designer. New, old and middle.' });
    /** The variant and the sentence of the email that a real run sends to one person. */
    const sentTo = async (roles: Role[], openings: Opening[], candidates = [FITS_ALL]) => {
      const { run, aws } = setup([{ uid: 'ann', roles }], { openings, candidates });
      const response = await run(ALL);
      const { text, html } = aws.sendHtmlEmail.mock.calls[0][0] as unknown as { text: string; html: string };
      return {
        variant: response.recipients[0].variant,
        reason: text
          .split('\n')
          .map((line) => /^You (?:are getting|received) this email (.+)$/.exec(line)?.[1])
          .find(Boolean),
        /** The role filter of the button's link; null: none. */
        roles: new URL(/Browse candidates: (\S+)/.exec(text)?.[1] ?? '').searchParams.get('role'),
        html,
      };
    };
    const BOTH: Role[] = [{ teamLead: true }, { team: 't-beta', teamLead: true }];

    it('says "your team" for one team with an open role, once for several roles', async () => {
      const email = await sentTo([{ teamLead: true }], [opening('t-acme'), opening('t-acme')]);
      expect(email).toMatchObject({ variant: 'one-team', reason: ONE, roles: 'Designer' });
    });

    it.each([[['t-acme', 't-beta']], [['t-acme']], [['t-beta']]])(
      'says "one of your teams" to a lead of two teams, with open roles on %j',
      async (teamUids) => {
        const openings = teamUids.map((teamUid) => opening(teamUid));
        expect(await sentTo(BOTH, openings)).toMatchObject({ variant: 'several-teams', reason: ONE_OF });
      }
    );

    it('says the Portfolio line to a lead of two teams with no open role', async () => {
      expect(await sentTo(BOTH, [])).toMatchObject({ variant: 'no-open-roles', reason: NONE, roles: null });
    });

    it('counts two lead roles on one team as one team', async () => {
      const roles = [
        { teamLead: true, role: 'CEO' },
        { teamLead: true, role: 'Founder' },
      ];
      expect(await sentTo(roles, [opening('t-acme')])).toMatchObject({ variant: 'one-team', reason: ONE });
    });

    it.each(['Founder', 'Recruiter'])('does not count the team of a "%s" without the lead mark', async (role) => {
      const alone = setup([{ uid: 'ann', roles: [{ role }] }], { openings: [opening('t-acme')] });
      expect(await alone.run(ALL)).toMatchObject({ audience: 0, sent: 0 });
      const noOpening = setup([{ uid: 'ann', roles: [{ role }] }]);
      expect(await noOpening.run(ALL)).toMatchObject({ audience: 0, sent: 0 });
      const roles = [{ teamLead: true }, { team: 't-beta', role }];
      expect(await sentTo(roles, [opening('t-beta')])).toMatchObject({ variant: 'no-open-roles', reason: NONE });
    });

    it('filters the link by the open roles of every team that qualifies them, newest first, and of no other', async () => {
      const openings = [
        opening('t-acme', { roleTitle: 'Old', publishedAt: ago(9) }),
        opening('t-beta', { roleTitle: 'New', publishedAt: ago(1) }),
        opening('t-acme', { roleTitle: 'Middle', publishedAt: ago(5) }),
        opening('t-acme', { roleTitle: 'Closed', inactiveAt: ago(1) }),
        opening('t-acme', { roleTitle: 'Group', boardGroup: 'MetaMask' }),
        opening('t-out', { roleTitle: 'Other' }),
      ];
      expect((await sentTo(BOTH, openings)).roles).toBe('Middle|Old|New');
      expect((await sentTo([{ teamLead: true }], openings)).roles).toBe('Middle|Old');
      expect((await sentTo([{ teamLead: true }, { team: 't-beta', role: 'Advisor' }], openings)).roles).toBe(
        'Middle|Old'
      );
    });

    describe('the role filter shows somebody on the Candidates page', () => {
      const filter = async (person: Record<string, unknown>) =>
        (await sentTo([{ teamLead: true }], [opening('t-acme')], [candidate('lena', person)])).roles;

      it.each<[string, Record<string, unknown>]>([
        ['title', { role: 'Product designer' }],
        ['bio', { bio: '<p>I am a designer</p>' }],
        ['skill', { skills: [{ title: 'Designer tools' }] }],
        ['name', { name: 'Des Designer' }],
        ['job', { experiences: [{ title: 'Designer', company: 'X', description: null, startDate: ago(900) }] }],
        ['CV', { cvImport: { uploadedAt: ago(1), originalFilename: 'a.pdf', payload: { role: 'Designer' } } }],
      ])('filters when a candidate fits by %s', async (_label, person) => {
        expect(await filter(person)).toBe('Designer');
      });

      it.each<[string, Record<string, unknown>]>([
        ['does another job', { role: 'Lawyer' }],
        ['is not looking', { role: 'Designer', jobSearchStatus: 'NOT_LOOKING' }],
        ['was rejected', { role: 'Designer', memberApproval: { state: 'REJECTED' } }],
        ['is deleted', { role: 'Designer', deletedAt: ago(1) }],
        ['is not a Job Aspirant', { role: 'Designer', policyAssignmentsV2: [] }],
      ])('is a plain link when the only one who could fit %s', async (_label, person) => {
        expect(await filter(person)).toBeNull();
      });
    });

    it('does not count a team where they only have another title', async () => {
      const roles = [{ role: 'Founder' }, { team: 't-beta', role: 'Advisor' }];
      for (const openings of [[opening('t-beta')], [opening('t-acme')]]) {
        expect(await setup([{ uid: 'ann', roles }], { openings }).run(ALL)).toMatchObject({ audience: 0, sent: 0 });
      }
    });

    it.each<[string, Opening]>([
      ['a role that was taken down', opening('t-acme', { inactiveAt: ago(1) })],
      ['an unpublished role', opening('t-acme', { publishedAt: null })],
      ...HIDDEN_JOB_OPENING_STATUSES.map((status): [string, Opening] => [
        `a role in status ${status}`,
        opening('t-acme', { status }),
      ]),
      ['a role of another team', opening('t-beta')],
      ['a role of no team', opening(null)],
      ['a board-group role', opening('t-acme', { boardGroup: 'MetaMask' })],
    ])('does not count %s', async (_label, row) => {
      expect(await sentTo([{ teamLead: true }], [row])).toMatchObject({ variant: 'no-open-roles', reason: NONE });
    });

    it("counts a team's own role next to a board-group role", async () => {
      const openings = [opening('t-acme', { boardGroup: 'MetaMask' }), opening('t-acme')];
      expect(await sentTo([{ teamLead: true }], openings)).toMatchObject({ variant: 'one-team', reason: ONE });
    });

    it('counts the variants of those who get the email only, in the response and in the log', async () => {
      const people: Person[] = [
        lead('ann'),
        lead('bob', { roles: BOTH }),
        lead('cy', { roles: [{ team: 't-beta', teamLead: true }] }),
        lead('dee', { email: null }),
        lead('eve', { roles: BOTH, notificationSetting: { activationEmailsEnabled: false } }),
        lead('gil'),
        lead('fox', ASPIRANT),
      ];
      const { run, db, aws } = setup(people, { openings: [opening('t-acme')] });
      const byUid = (response: Awaited<ReturnType<typeof run>>) =>
        Object.fromEntries(response.recipients.map(({ memberUid, variant }) => [memberUid, variant]));
      const all = {
        fox: null,
        ann: 'one-team',
        bob: 'several-teams',
        cy: 'no-open-roles',
        dee: 'one-team',
        eve: 'several-teams',
        gil: 'one-team',
      };
      const dry = await run({ dryRun: true });
      expect(byUid(dry)).toEqual(all);
      expect(dry).toMatchObject({
        wouldSend: 4,
        variants: { 'one-team': 2, 'several-teams': 1, 'no-open-roles': 1 },
      });

      db.all('jobOpening').push(opening('t-beta'));
      aws.sendHtmlEmail.mockImplementation(async ({ to }) => {
        if (to[0] === 'gil@example.com') throw new Error('boom');
        return { MessageId: 'x' };
      });
      const real = await run(ALL);
      expect(byUid(real)).toEqual({ ...all, cy: 'one-team' });
      expect(real).toMatchObject({
        sent: 3,
        failed: 1,
        variants: { 'one-team': 2, 'several-teams': 1, 'no-open-roles': 0 },
      });
      expect(logs[logs.length - 1]).toContain(' variants={"one-team":2,"several-teams":1,"no-open-roles":0} ');
      expect(logs.join('\n')).not.toMatch(/Acme|Beta/);
    });

    it('gives a person who stopped being a Job Aspirant during the run the variant they got', async () => {
      const { run, audience, db } = setup([lead('ann', ASPIRANT)]);
      const list = audience.list.bind(audience);
      jest.spyOn(audience, 'list').mockImplementation(async (...args) => {
        const members = await list(...args);
        db.all('member')[0].policyAssignmentsV2 = [];
        return members;
      });
      const response = await run(ALL);
      expect(response).toMatchObject({ sent: 1, variants: { 'no-open-roles': 1 } });
      expect(response.recipients[0]).toMatchObject({ status: 'sent', variant: 'no-open-roles' });
    });

    it('reads the openings and the candidates once for the whole run', async () => {
      const { run, db, pool } = setup([lead('ann'), lead('bob', { roles: BOTH }), lead('cy')], {
        openings: [opening('t-acme'), opening('t-beta', { roleTitle: 'Writer' })],
        candidates: [FITS_ALL],
      });
      const searchTexts = jest.spyOn(pool, 'searchTexts');
      await run(ALL);
      expect(db.findManyCalls('jobOpening')).toBe(1);
      expect(searchTexts).toHaveBeenCalledTimes(1);
      // The audience, and the candidates.
      expect(db.findManyCalls('member')).toBe(2);
    });

    it('does not read the candidates when no team has an open role', async () => {
      const { run, pool } = setup([lead('ann')], { candidates: [FITS_ALL] });
      const searchTexts = jest.spyOn(pool, 'searchTexts');
      await run(ALL);
      expect(searchTexts).not.toHaveBeenCalled();
    });

    it('fails before any email when the read of the candidates fails', async () => {
      const { run, pool, aws, sends } = setup([lead('ann')], { openings: [opening('t-acme')] });
      jest.spyOn(pool, 'searchTexts').mockRejectedValue(new Error('db down'));
      await expect(run(ALL)).rejects.toThrow('db down');
      expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
      expect(sends()).toEqual([]);
    });

    it.each([ALL, { dryRun: true }])(
      'fails before any email when the read of the openings fails (%j)',
      async (options) => {
        const { run, audience, aws, sends } = setup([lead('ann'), lead('bob')]);
        jest.spyOn(audience, 'openRoleTitles').mockRejectedValue(new Error('db down'));
        await expect(run(options)).rejects.toThrow('db down');
        expect(aws.sendHtmlEmail).not.toHaveBeenCalled();
        expect(sends()).toEqual([]);
      }
    );
  });

  it('logs each result as it happens and a summary with the totals, without addresses', async () => {
    const { run, aws } = setup([lead('ann', ASPIRANT), lead('bob'), lead('cy')]);
    aws.sendHtmlEmail.mockImplementation(async ({ to }) => {
      // The first result is in the log before the next email goes out.
      if (to[0] === 'cy@example.com') expect(logs).toContain('candidates-launch (send) member bob: sent');
      return { MessageId: 'x' };
    });
    await run(ALL);
    expect(logs).toContain('candidates-launch (send) member ann: skipped:job-aspirant');
    expect(logs).toContain('candidates-launch (send) member cy: sent');
    expect(logs[logs.length - 1]).toBe(
      'candidates-launch run mode=send audience=2 reasons={"lead":2,"founder":0,"recruiter":0} wouldSend=0 sent=2 skipped={"job-aspirant":1} failed=0 sendUnconfirmed=0 variants={"one-team":0,"several-teams":0,"no-open-roles":2} notInAudience=0'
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
    // Hidden in the design (LAB-3725).
    expect(email.html + email.text).not.toContain('because you are a member of the Protocol Labs network');
    expect(email.text).toContain('Cheers,\nThe LabOS Team\n\nManage preferences: ');
    // The phone picture needs the shell's opt-in CSS.
    expect(email.html).toContain('.email-phone-only { display: block !important; max-height: none !important; }');
    expect(email.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(analytics.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ distinctId: 'ann', properties: { kind: 'candidates-launch', teamUid: null } })
    );
  });
});
