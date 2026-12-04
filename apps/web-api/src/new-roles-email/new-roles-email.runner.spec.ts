import { NewRolesEmailRunResponseSchema } from 'libs/contracts/src/schema/new-roles-email';
import type { ActivationEmailInput, ActivationEmailResult } from '../activation-emails/activation-email.service';
import { activationEmailHash, verifyActivationEmailStopToken } from '../activation-emails/activation-email-token.util';
import { NewRolesEmailRunner, selectionWhere } from './new-roles-email.runner';
import type { J3CandidateRole } from './new-roles-email.logic';

const NOW = new Date('2026-12-08T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

type Fields = {
  uid: string;
  roleTitle: string;
  roleCategory: string | null;
  department: null;
  seniority: null;
  location: string[];
};
const fields = (
  uid: string,
  roleTitle = 'Rust Engineer',
  roleCategory: string | null = 'Engineering',
  location: string[] = []
): Fields => ({
  uid,
  roleTitle,
  roleCategory,
  department: null,
  seniority: null,
  location,
});

type Member = {
  uid: string;
  name: string;
  deletedAt: Date | null;
  accessLevel: string | null;
  memberApproval: { state: string } | null;
  activity: { lastSeenAt: Date | null } | null;
  policyAssignmentsV2: Array<{ uid: string }>;
  jobAlerts: Array<{ uid: string }>;
  savedJobOpenings: Array<{ createdAt: Date; jobOpening: Fields }>;
  jobOpeningInterests: Array<{ createdAt: Date; jobOpening: Fields }>;
  jobApplications: Array<{ createdAt: Date; jobOpening: Fields }>;
  teamMemberRoles: Array<{ teamUid: string }>;
};

/** A Job Aspirant last seen 40 days ago who saved a Rust role 45 days ago. */
const aspirant = (uid: string, over: Partial<Member> = {}): Member => ({
  uid,
  name: 'Ada Lovelace',
  deletedAt: null,
  accessLevel: 'L1',
  memberApproval: { state: 'APPROVED' },
  activity: { lastSeenAt: ago(40) },
  policyAssignmentsV2: [{ uid: 'pa' }],
  jobAlerts: [],
  savedJobOpenings: [{ createdAt: ago(45), jobOpening: fields('saved-role') }],
  jobOpeningInterests: [],
  jobApplications: [],
  teamMemberRoles: [],
  ...over,
});

const opening = (uid: string, publishedAt: Date, over: Partial<J3CandidateRole> = {}): J3CandidateRole => ({
  ...fields(uid),
  workMode: null,
  teamUid: 'beta',
  location: ['Remote'],
  publishedAt,
  team: { uid: 'beta', name: 'Beta', logo: null },
  ...over,
});

function setup(opts: {
  members: Member[];
  roles?: J3CandidateRole[];
  results?: Record<string, ActivationEmailResult | Error>;
}) {
  const prisma = {
    member: {
      findMany: jest.fn(
        async (query: {
          where: { uid?: { in: string[] }; AND?: Array<{ uid?: { gt: string } }> };
          take?: number;
          cursor?: { uid: string };
          skip?: number;
        }) => {
          if (query.where.uid) return opts.members.filter((m) => query.where.uid?.in.includes(m.uid));
          const after = query.where.AND?.find((part) => part.uid)?.uid?.gt;
          const sorted = [...opts.members]
            .sort((a, b) => a.uid.localeCompare(b.uid))
            .filter((m) => after === undefined || m.uid > after);
          // Prisma cursor paging too, so a regression to it ends instead of looping.
          const index = query.cursor ? sorted.findIndex((m) => m.uid === query.cursor?.uid) : 0;
          const start = index < 0 ? sorted.length : index + (query.skip ?? 0);
          return sorted.slice(start, start + (query.take ?? sorted.length));
        }
      ),
      findUnique: jest.fn(async ({ where }: { where: { uid: string } }) => ({ email: `${where.uid}@example.com` })),
    },
  };
  const jobOpeningsQuery = { findNewMatchesSince: jest.fn(async () => opts.roles ?? []) };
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
  const runner = new NewRolesEmailRunner(
    prisma as never,
    jobOpeningsQuery as never,
    activationEmails as never,
    aws as never
  );
  return { runner, prisma, jobOpeningsQuery, activationEmails, sent };
}

describe('NewRolesEmailRunner (LAB-3505)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.ACTIVATION_EMAIL_DRY_RUN = 'false';
    process.env.ACTIVATION_EMAIL_TOKEN_SECRET = 'test-secret';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('sends J3 through the shared send with the new matching roles', async () => {
    const roles = [
      opening('r-new', ago(3)),
      opening('r-old', ago(20)),
      opening('r-design', ago(2), { roleTitle: 'Product Designer', roleCategory: 'Design' }),
    ];
    const { runner, sent, jobOpeningsQuery } = setup({ members: [aspirant('ada')], roles });
    const result = await runner.run({}, NOW);

    expect(jobOpeningsQuery.findNewMatchesSince).toHaveBeenCalledWith(
      expect.objectContaining({ sort: 'newest' }),
      ago(90)
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(
      expect.objectContaining({
        memberUid: 'ada',
        kind: 'new-roles',
        profilePrompt: true,
        teamUid: null,
        notSeenSince: ago(30),
        subject: '2 new roles like the ones you viewed',
        trackProperties: { roleCount: 2, shownCount: 2, locationFilterApplied: false },
      })
    );
    expect(sent[0].text('stop')).toContain('Last month you looked at Engineering roles. 2 new ones were posted since.');
    // "Keep your profile up to date" opens the recipient's own member page.
    expect(sent[0].text('stop')).toContain(
      'Keep your profile up to date: https://ui.example.com/members/ada?utm_source=activation_email&utm_medium=email&utm_campaign=j3'
    );
    // "See all new roles" filters on the signal categories of the matched roles.
    expect(sent[0].text('stop')).toContain('/jobs?roleCategory=Engineering&sort=newest');
    expect(result.mode).toBe('send');
    expect(result.members).toEqual([
      expect.objectContaining({
        memberUid: 'ada',
        status: 'ran',
        signalCount: 1,
        topics: ['Engineering'],
        roleCount: 2,
        shownRoles: [
          expect.objectContaining({ uid: 'r-new', isNew: true }),
          expect.objectContaining({ uid: 'r-old', isNew: false }),
        ],
        recipient: { status: 'sent' },
      }),
    ]);
    expect(NewRolesEmailRunResponseSchema.parse(result)).toEqual(result);
  });

  it('counts only roles published after the last visit', async () => {
    const roles = [opening('before', ago(41)), opening('after', ago(39))];
    const { runner, sent } = setup({
      members: [aspirant('ada', { savedJobOpenings: [{ createdAt: ago(60), jobOpening: fields('s') }] })],
      roles,
    });
    await runner.run({}, NOW);
    expect(sent[0].trackProperties).toEqual({ roleCount: 1, shownCount: 1, locationFilterApplied: false });
  });

  it.each([
    [
      'no lastSeenAt and saved a role 5 days ago',
      { activity: null, savedJobOpenings: [{ createdAt: ago(5), jobOpening: fields('s') }] },
    ],
    [
      'an old lastSeenAt and applied 10 days ago',
      { activity: { lastSeenAt: ago(40) }, jobApplications: [{ createdAt: ago(10), jobOpening: fields('a') }] },
    ],
  ])('counts a signal as a visit: no J3 for a member with %s', async (_label, over) => {
    const { runner, activationEmails } = setup({
      members: [aspirant('ada', over as Partial<Member>)],
      roles: [opening('r1', ago(2))],
    });
    const result = await runner.run({ memberUids: ['ada'] }, NOW);
    expect(activationEmails.send).not.toHaveBeenCalled();
    expect(result.members[0].status).toBe('seen-recently');
  });

  it('uses the newest signal when the member has no lastSeenAt', async () => {
    const roles = [opening('before', ago(46)), opening('after', ago(44))];
    const { runner, sent } = setup({ members: [aspirant('ada', { activity: null })], roles });
    await runner.run({}, NOW);
    expect(sent).toHaveLength(1);
    expect(sent[0].trackProperties).toEqual({ roleCount: 1, shownCount: 1, locationFilterApplied: false });
  });

  it('sends nothing when no new role matches', async () => {
    const { runner, activationEmails } = setup({
      members: [aspirant('ada')],
      roles: [opening('design', ago(3), fields('design', 'Product Designer', 'Design'))],
    });
    const result = await runner.run({}, NOW);
    expect(activationEmails.send).not.toHaveBeenCalled();
    expect(result.members[0]).toEqual(
      expect.objectContaining({ status: 'no-new-roles', roleCount: 0, recipient: null })
    );
  });

  it('leaves out roles of the member’s own teams and roles they applied to', async () => {
    const roles = [opening('own', ago(3), { teamUid: 'acme' }), opening('applied', ago(3)), opening('other', ago(3))];
    const { runner, sent } = setup({
      members: [
        aspirant('ada', {
          teamMemberRoles: [{ teamUid: 'acme' }],
          // Applied 200 days ago: no signal, still applied.
          jobApplications: [{ createdAt: ago(200), jobOpening: fields('applied') }],
        }),
      ],
      roles,
    });
    const result = await runner.run({}, NOW);
    expect(result.members[0].shownRoles.map((r) => r.uid)).toEqual(['other']);
    expect(result.members[0].signalCount).toBe(1);
    expect(sent[0].trackProperties).toEqual({ roleCount: 1, shownCount: 1, locationFilterApplied: false });
  });

  it('shows 3 cards and counts all matching roles', async () => {
    const roles = [1, 2, 3, 4, 5].map((n) => opening(`r${n}`, ago(n)));
    const { runner, sent } = setup({ members: [aspirant('ada')], roles });
    const result = await runner.run({}, NOW);
    expect(sent[0].subject).toBe('5 new roles like the ones you viewed');
    expect(sent[0].trackProperties).toEqual({ roleCount: 5, shownCount: 3, locationFilterApplied: false });
    expect(result.members[0].shownRoles.map((r) => r.uid)).toEqual(['r1', 'r2', 'r3']);
  });

  it.each([
    ['has a live job alert', { jobAlerts: [{ uid: 'alert' }] }, 'has-job-alert'],
    ['was seen 10 days ago', { activity: { lastSeenAt: ago(10) } }, 'seen-recently'],
    ['is not a Job Aspirant', { policyAssignmentsV2: [] }, 'not-job-aspirant'],
    ['is Rejected', { accessLevel: 'Rejected' }, 'rejected'],
    ['was rejected in approval', { memberApproval: { state: 'REJECTED' } }, 'rejected'],
    ['has no signal in 90 days', { savedJobOpenings: [] }, 'no-signals'],
    ['is deleted', { deletedAt: ago(1) }, 'unknown-member'],
  ] as const)('sends nothing to a member who %s', async (_label, over, status) => {
    const { runner, activationEmails } = setup({
      members: [aspirant('ada', over as Partial<Member>)],
      roles: [opening('r1', ago(3))],
    });
    const result = await runner.run({ memberUids: ['ada'] }, NOW);
    expect(activationEmails.send).not.toHaveBeenCalled();
    expect(result.members[0]).toEqual(expect.objectContaining({ memberUid: 'ada', status, recipient: null }));
  });

  it('reports an unknown member uid', async () => {
    const { runner } = setup({ members: [] });
    const result = await runner.run({ memberUids: ['ghost'] }, NOW);
    expect(result.members).toEqual([
      expect.objectContaining({ memberUid: 'ghost', status: 'unknown-member', roleCount: 0 }),
    ]);
  });

  it('reports the shared send rules’ skip and a failed send, and goes on to the next member', async () => {
    const { runner, sent } = setup({
      members: [aspirant('a'), aspirant('b'), aspirant('c')],
      roles: [opening('r1', ago(3))],
      results: { a: { status: 'skipped', reason: 'cap' }, b: new Error('SES down') },
    });
    const result = await runner.run({}, NOW);
    expect(sent.map((input) => input.memberUid)).toEqual(['a', 'b', 'c']);
    expect(result.members.map((m) => m.recipient)).toEqual([
      { status: 'skipped', reason: 'cap' },
      { status: 'failed', reason: 'error' },
      { status: 'sent' },
    ]);
  });

  it('reads the cron’s members in batches with the selection filter, and the roles once', async () => {
    const members = Array.from({ length: 201 }, (_, i) => aspirant(`m${String(i).padStart(3, '0')}`));
    const { runner, prisma, jobOpeningsQuery, sent } = setup({ members, roles: [opening('r1', ago(3))] });
    await runner.run({}, NOW);
    expect(prisma.member.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.member.findMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({ where: selectionWhere(ago(30), ago(90)), take: 200, orderBy: { uid: 'asc' } })
    );
    // `uid > last uid`, not a Prisma cursor with `skip: 1`, which drops a member when the cursor row left the selection.
    const second = prisma.member.findMany.mock.calls[1][0] as unknown as Record<string, unknown>;
    expect(second.where).toEqual({ AND: [selectionWhere(ago(30), ago(90)), { uid: { gt: 'm199' } }] });
    expect(second).not.toHaveProperty('cursor');
    expect(second).not.toHaveProperty('skip');
    expect(jobOpeningsQuery.findNewMatchesSince).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(201);
    expect(new Set(sent.map((input) => input.memberUid)).size).toBe(201);
  });

  it('reads saved roles and interest of the last 90 days, every application, and only current team roles', async () => {
    const { runner, prisma } = setup({ members: [aspirant('ada')] });
    await runner.run({ memberUids: ['ada'] }, NOW);
    const select = (
      prisma.member.findMany.mock.calls[0][0] as unknown as { select: Record<string, { where?: unknown }> }
    ).select;
    expect(select.savedJobOpenings.where).toEqual({ createdAt: { gte: ago(90) } });
    expect(select.jobOpeningInterests.where).toEqual({ createdAt: { gte: ago(90) } });
    expect(select.jobApplications.where).toBeUndefined();
    expect(select.jobAlerts.where).toEqual({ deletedAt: null });
    expect(select.teamMemberRoles.where).toEqual({ OR: [{ endDate: null }, { endDate: { gt: NOW } }] });
  });

  it('selects live, non-rejected Job Aspirants not seen for 30 days, with a signal and no live job alert', () => {
    const where = selectionWhere(ago(30), ago(90));
    expect(where).toEqual(
      expect.objectContaining({
        deletedAt: null,
        email: { not: null },
        policyAssignmentsV2: { some: { policy: { code: 'job_aspirant' } } },
        jobAlerts: { none: { deletedAt: null } },
      })
    );
    expect(where.AND).toEqual(
      expect.arrayContaining([
        { NOT: { memberApproval: { state: 'REJECTED' } } },
        {
          OR: [
            { activity: { is: null } },
            { activity: { is: { lastSeenAt: null } } },
            { activity: { is: { lastSeenAt: { lt: ago(30) } } } },
          ],
        },
        {
          savedJobOpenings: { none: { createdAt: { gte: ago(30) } } },
          jobOpeningInterests: { none: { createdAt: { gte: ago(30) } } },
          jobApplications: { none: { createdAt: { gte: ago(30) } } },
        },
        {
          OR: [
            { savedJobOpenings: { some: { createdAt: { gte: ago(90) } } } },
            { jobOpeningInterests: { some: { createdAt: { gte: ago(90) } } } },
            { jobApplications: { some: { createdAt: { gte: ago(90) } } } },
          ],
        },
      ])
    );
  });

  it('renders without sending, with a real stop token, and says why a send would not go', async () => {
    const { runner, activationEmails } = setup({
      members: [
        aspirant('ada', {
          activity: { lastSeenAt: ago(10) },
          savedJobOpenings: [{ createdAt: ago(12), jobOpening: fields('s') }],
        }),
      ],
      roles: [opening('r1', ago(3))],
    });
    const result = await runner.run({ memberUids: ['ada'], renderOnly: true }, NOW);
    expect(activationEmails.send).not.toHaveBeenCalled();
    expect(result.mode).toBe('render');
    const member = result.members[0];
    expect(member.status).toBe('seen-recently');
    expect(member.recipient).toEqual({ status: 'rendered' });
    expect(member.email?.subject).toBe('1 new role like the ones you viewed');
    expect(member.email?.text).toContain('Keep your profile up to date: https://ui.example.com/members/ada?');
    expect(member.email?.html).toContain('Manage preferences');
    const token = decodeURIComponent(/stop\?token=([^&\s]+)/.exec(member.email?.text ?? '')?.[1] ?? '');
    expect(token).not.toBe('preview');
    const payload = verifyActivationEmailStopToken(token, Number.MAX_SAFE_INTEGER);
    expect(payload.memberUid).toBe('ada');
    expect(payload.emailHash).toBe(activationEmailHash('ada@example.com'));
  });

  it('renders nothing for a member without a new role', async () => {
    const { runner } = setup({ members: [aspirant('ada')], roles: [] });
    const result = await runner.run({ memberUids: ['ada'], renderOnly: true }, NOW);
    expect(result.members[0]).toEqual(expect.objectContaining({ status: 'no-new-roles', recipient: null }));
    expect(result.members[0].email).toBeUndefined();
  });

  describe('location filter (LAB-3535)', () => {
    const berlinSaves = [
      { createdAt: ago(45), jobOpening: fields('s1', 'Rust Engineer', 'Engineering', ['Berlin']) },
      { createdAt: ago(50), jobOpening: fields('s2', 'Rust Developer', 'Engineering', ['Berlin, Germany', 'berlin']) },
    ];
    const roles = () => [
      opening('r-berlin', ago(3), { location: ['Berlin'] }),
      opening('r-nyc', ago(2), { location: ['New York'] }),
      opening('r-remote', ago(4), { location: ['Remote'] }),
    ];

    it('two distinct roles in one location drop the other-location matches before N, the cards and the link', async () => {
      const { runner, sent } = setup({ members: [aspirant('ada', { savedJobOpenings: berlinSaves })], roles: roles() });
      const result = await runner.run({}, NOW);
      expect(result.members[0]).toEqual(
        expect.objectContaining({
          status: 'ran',
          roleCount: 2,
          shownRoles: [expect.objectContaining({ uid: 'r-berlin' }), expect.objectContaining({ uid: 'r-remote' })],
        })
      );
      expect(result.members[0].locationFilter).toBeUndefined();
      expect(sent[0].subject).toBe('2 new roles like the ones you viewed');
      expect(sent[0].trackProperties).toEqual({ roleCount: 2, shownCount: 2, locationFilterApplied: true });
      expect(sent[0].text('stop')).toContain('/jobs?roleCategory=Engineering&location=Berlin%7CRemote&sort=newest');
    });

    it('does not count activity older than 90 days', async () => {
      const member = aspirant('ada', {
        savedJobOpenings: [berlinSaves[0]],
        jobApplications: [
          { createdAt: ago(120), jobOpening: fields('old-app', 'Rust Engineer', 'Engineering', ['Berlin']) },
        ],
      });
      const { runner, sent } = setup({ members: [member], roles: roles() });
      const result = await runner.run({}, NOW);
      expect(result.members[0].roleCount).toBe(3);
      expect(sent[0].trackProperties).toEqual(expect.objectContaining({ locationFilterApplied: false }));
      expect(sent[0].text('stop')).toContain('/jobs?roleCategory=Engineering&sort=newest');
    });

    it('skips the member as today when the filter leaves no match', async () => {
      const { runner, sent } = setup({
        members: [aspirant('ada', { savedJobOpenings: berlinSaves })],
        roles: [opening('r-nyc', ago(2), { location: ['New York'] })],
      });
      const result = await runner.run({}, NOW);
      expect(result.members[0]).toEqual(expect.objectContaining({ status: 'no-new-roles', roleCount: 0 }));
      expect(sent).toHaveLength(0);
    });

    it('reports the filter per member in renderOnly, also when it is off', async () => {
      const { runner } = setup({
        members: [
          aspirant('ada', { savedJobOpenings: berlinSaves }),
          aspirant('bob', {
            savedJobOpenings: [
              berlinSaves[0],
              { createdAt: ago(46), jobOpening: fields('s3', 'Rust Engineer', 'Engineering', ['Paris']) },
            ],
          }),
        ],
        roles: roles(),
      });
      const result = await runner.run({ memberUids: ['ada', 'bob', 'ghost'], renderOnly: true }, NOW);
      expect(result.members.map((m) => m.locationFilter)).toEqual([
        { applied: true, locations: ['berlin'], locatedSignalRoleCount: 2, matchesBefore: 3, matchesAfter: 2 },
        { applied: false, locations: [], locatedSignalRoleCount: 2, matchesBefore: 3, matchesAfter: 3 },
        undefined,
      ]);
      expect(NewRolesEmailRunResponseSchema.parse(result)).toEqual(result);
    });

    it('reads the signal roles’ locations', async () => {
      const { runner, prisma } = setup({ members: [aspirant('ada')] });
      await runner.run({ memberUids: ['ada'] }, NOW);
      const select = (
        prisma.member.findMany.mock.calls[0][0] as unknown as {
          select: Record<string, { select: { jobOpening: { select: Record<string, boolean> } } }>;
        }
      ).select;
      for (const relation of ['savedJobOpenings', 'jobOpeningInterests', 'jobApplications']) {
        expect(select[relation].select.jobOpening.select.location).toBe(true);
      }
    });
  });
});
