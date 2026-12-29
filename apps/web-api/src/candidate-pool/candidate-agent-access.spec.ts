jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));

import { JobSearchStatus, MemberCvImportStatus } from '@prisma/client';
import * as summaryInput from '../candidate-ai-summaries/summary-input';
import { candidateInput } from '../labos-agent/labos-agent-candidate-input';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { candidateAgentScope } from './candidate-agent.constants';
import { CandidatePoolService } from './candidate-pool.service';

/** LAB-3783: who may ask the agent about whom. The real `where` clauses run over in-memory rows. */

const DAY = 24 * 60 * 60 * 1000;
const policies = (...codes: string[]) => codes.map((code) => ({ uid: code, policy: { code } }));
const team = (uid: string, status: string, title: string) => ({
  uid,
  name: uid,
  status,
  communityAffiliations: [{ title }],
});

const VIEWERS: Record<string, [allowed: boolean, member: object, role?: object]> = {
  admin: [true, { isDirectoryAdmin: true }],
  'admin who is a Job Aspirant': [true, { isDirectoryAdmin: true, policyAssignmentsV2: policies('job_aspirant') }],
  lead: [true, {}, { teamLead: true }],
  permission: [true, { policyAssignmentsV2: policies('founder_plc_other') }],
  'permission Job Aspirant': [false, { policyAssignmentsV2: policies('founder_plc_other', 'job_aspirant') }],
  'pending permission': [
    false,
    { policyAssignmentsV2: policies('founder_plc_other'), memberApproval: { state: 'PENDING' } },
  ],
  'investor policy': [false, { policyAssignmentsV2: policies('investor_pl') }],
  'title Co-Founder': [false, {}, { role: 'Co-Founder' }],
  'title Recruiter': [false, {}, { role: 'Recruiter' }],
  'title Hiring manager': [false, {}, { role: 'HIRING manager' }],
  'title Head of Talent': [false, {}, { role: 'Head of Talent' }],
  'title Engineer': [false, {}, { role: 'Engineer' }],
  'no role': [false, {}],
  'ended role': [false, {}, { teamLead: true, endDate: new Date(Date.now() - DAY) }],
  'lead of an INACTIVE team': [false, {}, { teamLead: true, teamUid: 't-gone' }],
  'lead outside the Portfolio': [false, {}, { teamLead: true, teamUid: 't-out' }],
  'lead who is a Job Aspirant': [false, { policyAssignmentsV2: policies('job_aspirant') }, { teamLead: true }],
  'pending lead': [false, { memberApproval: { state: 'PENDING' } }, { teamLead: true }],
};

const CANDIDATES: Record<string, [inPool: boolean, member: object]> = {
  looking: [true, {}],
  'no status': [true, { jobSearchStatus: null }],
  rejected: [false, { memberApproval: { state: 'REJECTED' } }],
  deleted: [false, { deletedAt: new Date() }],
  'not looking': [false, { jobSearchStatus: JobSearchStatus.NOT_LOOKING }],
  'not an aspirant': [false, { policyAssignmentsV2: [] }],
};

function world(looking: object = {}) {
  const members = [
    ...Object.entries(VIEWERS).map(([uid, [, member]]) => ({
      uid,
      name: uid,
      deletedAt: null,
      isServiceAccount: false,
      accessLevel: 'L4',
      memberApproval: { state: 'APPROVED' },
      policyAssignmentsV2: [],
      isDirectoryAdmin: false,
      // Two callers are Job Aspirants: not in the pool.
      jobSearchStatus: JobSearchStatus.NOT_LOOKING,
      ...member,
    })),
    ...Object.entries(CANDIDATES).map(([uid, [, member]]) => ({
      uid,
      name: 'Ana Morgan',
      bio: 'Writes Go.',
      email: 'ana@mail.example',
      deletedAt: null,
      jobSearchStatus: JobSearchStatus.ACTIVELY_LOOKING,
      memberApproval: { state: 'APPROVED' },
      policyAssignmentsV2: policies('job_aspirant'),
      role: 'Engineer',
      customSkills: ['Go'],
      skills: [],
      experiences: [],
      cvImport: null,
      createdAt: new Date(),
      image: null,
      location: null,
      ...member,
      ...(uid === 'looking' ? looking : {}),
    })),
  ];
  const teamMemberRole = Object.entries(VIEWERS).flatMap(([memberUid, [, , role]]) =>
    role ? [{ memberUid, teamUid: 't-acme', teamLead: false, role: null, endDate: null, ...role }] : []
  );
  const client = new InMemoryPrisma({
    member: members,
    team: [
      team('t-acme', 'ACTIVE', 'PL Portfolio'),
      team('t-gone', 'INACTIVE', 'PL Portfolio'),
      team('t-out', 'ACTIVE', 'Other'),
    ],
    teamMemberRole,
    jobOpening: [],
  }).client() as unknown as Record<string, Record<string, (args: unknown) => unknown>>;
  /** Every read of the database, in order. */
  const reads: string[] = [];
  const prisma = new Proxy(client, {
    get: (tables, model: string) =>
      new Proxy(tables[model], {
        get: (table, method: string) => (args: unknown) => {
          reads.push(`${model}.${method}`);
          return table[method](args);
        },
      }),
  }) as never;
  const findMemberByEmail = jest.fn(async (email: string) => {
    reads.push('findMemberByEmail');
    return members.find((member) => member.uid === email) ?? null;
  });
  const isEnabled = jest.fn().mockResolvedValue(true);
  const CANDIDATES_VIEW_POLICIES = new Set([
    'directory_admin_pl_internal',
    'founder_plc_plvs',
    'founder_plc_crypto',
    'founder_plc_founder_forge',
    'founder_plc_neuro',
    'founder_pln_close_contributor',
    'founder_plc_other',
    'founder_pln_other',
  ]);
  const pool = new CandidatePoolService(
    prisma,
    { findMemberByEmail } as never,
    {} as never,
    {} as never,
    { isEnabled } as never,
    {
      hasPermission: async (memberUid: string, permissionCode: string) => ({
        memberUid,
        permissionCode,
        allowed:
          permissionCode === 'candidates.view' &&
          Boolean(
            members
              .find((member) => member.uid === memberUid)
              ?.policyAssignmentsV2?.some(({ policy }: { policy: { code: string } }) =>
                CANDIDATES_VIEW_POLICIES.has(policy.code)
              )
          ),
      }),
    } as never
  );
  const edit = (uid: string, data: object) => client.member.update({ where: { uid }, data });
  return { pool, reads, isEnabled, teamMemberRole, edit };
}

const env = { ...process.env };
const setSwitch = (enabled?: string, uids?: string) => {
  process.env = { ...env };
  delete process.env.CANDIDATE_AGENT_ENABLED;
  delete process.env.CANDIDATE_AGENT_MEMBER_UIDS;
  if (enabled !== undefined) process.env.CANDIDATE_AGENT_ENABLED = enabled;
  if (uids !== undefined) process.env.CANDIDATE_AGENT_MEMBER_UIDS = uids;
};

describe('candidateForAgent', () => {
  beforeEach(() => setSwitch('true', 'all'));
  afterAll(() => {
    process.env = env;
  });

  it.each(Object.entries(VIEWERS))('caller: %s', async (uid, [allowed]) => {
    const found = await world().pool.candidateForAgent(uid, 'looking');
    expect(found?.uid ?? null).toBe(allowed ? 'looking' : null);
  });

  it.each(Object.entries(CANDIDATES))('candidate: %s', async (uid, [inPool]) => {
    for (const viewer of ['admin', 'lead']) {
      const found = await world().pool.candidateForAgent(viewer, uid);
      expect(found?.uid ?? null).toBe(inPool ? uid : null);
    }
  });

  it('is null for an unknown candidate, an unknown caller and no caller', async () => {
    const { pool } = world();
    await expect(pool.candidateForAgent('admin', 'nobody')).resolves.toBeNull();
    await expect(pool.candidateForAgent('nobody', 'looking')).resolves.toBeNull();
    await expect(pool.candidateForAgent(undefined, 'looking')).resolves.toBeNull();
  });

  it('is checked again on each call', async () => {
    const { pool, teamMemberRole } = world();
    await expect(pool.candidateForAgent('lead', 'looking')).resolves.toMatchObject({ uid: 'looking' });
    Object.assign(teamMemberRole.find((role) => role.memberUid === 'lead') ?? {}, {
      endDate: new Date(Date.now() - DAY),
    });
    await expect(pool.candidateForAgent('lead', 'looking')).resolves.toBeNull();
  });

  it('gives no email', async () => {
    const found = await world().pool.candidateForAgent('lead', 'looking');
    expect(JSON.stringify(found)).toContain('Writes Go.');
    expect(JSON.stringify(found)).not.toContain('ana@mail.example');
  });

  it.each([
    ['off', undefined, 'all'],
    ['a value that is not true', '1', 'all'],
    ['on with no list', 'true', undefined],
    ['on with an empty list', 'true', ' , '],
    ['on without this candidate', 'true', 'no status'],
    ['on with `all` as one of the items', 'true', 'all,no status'],
  ])('switch %s: nobody, and nothing is read about the candidate', async (_name, enabled, uids) => {
    setSwitch(enabled, uids);
    const { pool, reads } = world();
    await expect(pool.candidateForAgent('admin', 'looking')).resolves.toBeNull();
    expect(reads).toEqual(['findMemberByEmail']);
  });

  it.each(['no role', 'ended role', 'nobody'])(
    'caller %s: the same reads for a listed, an unlisted and an unknown uid, so the time tells nothing',
    async (caller) => {
      setSwitch('true', 'looking');
      const readsFor = async (memberUid: string) => {
        const { pool, reads } = world();
        await expect(pool.candidateForAgent(caller, memberUid)).resolves.toBeNull();
        return reads;
      };
      const listed = await readsFor('looking');
      expect(listed[0]).toBe('findMemberByEmail');
      expect(listed).not.toContain('member.findFirst');
      expect(await readsFor('no status')).toEqual(listed);
      expect(await readsFor('not a member')).toEqual(listed);
    }
  );

  it('reads the candidate for a caller who may ask, so the reads above are really recorded', async () => {
    const { pool, reads } = world();
    await pool.candidateForAgent('lead', 'looking');
    expect(reads).toEqual(['findMemberByEmail', expect.stringMatching(/^teamMemberRole\./), 'member.findFirst']);
  });

  it.each([
    ['True', 'looking'],
    [' TRUE ', ' x , looking '],
    ['true', 'ALL'],
  ])('switch %p with %p lets the candidate through', async (enabled, uids) => {
    setSwitch(enabled, uids);
    await expect(world().pool.candidateForAgent('admin', 'looking')).resolves.toMatchObject({ uid: 'looking' });
  });

  it('does not follow the switch of the summaries', () => {
    setSwitch();
    process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
    process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'all';
    expect(candidateAgentScope()).toEqual([]);
  });
});

describe('agentAvailable on the list', () => {
  afterAll(() => {
    process.env = env;
  });
  const available = async ({ pool }: ReturnType<typeof world>) =>
    (await pool.list('lead')).candidates.filter((item) => item.agentAvailable).map((item) => item.uid);

  it('is true for the candidates of the switch only', async () => {
    setSwitch('true', 'looking');
    const w = world();
    await expect(available(w)).resolves.toEqual(['looking']);
    expect((await w.pool.list('lead')).candidates).toHaveLength(2);
    expect(w.isEnabled).toHaveBeenCalledWith('lead');
  });

  it('is false for a caller without the agent', async () => {
    setSwitch('true', 'all');
    const w = world();
    await expect(available(w)).resolves.toHaveLength(2);
    w.isEnabled.mockResolvedValue(false);
    await expect(available(w)).resolves.toEqual([]);
  });

  it('is false with the switch off, without a read of the agent access', async () => {
    setSwitch('false', 'all');
    const w = world();
    await expect(available(w)).resolves.toEqual([]);
    expect(w.isEnabled).not.toHaveBeenCalled();
  });
});

describe('agentReadsCv on the list', () => {
  afterAll(() => {
    process.env = env;
  });
  const parsed = { role: 'Engineer', skills: ['Go'], experiences: [] };
  const cv = (status: MemberCvImportStatus, payload: unknown) => ({
    status,
    payload,
    uploadedAt: new Date(),
    updatedAt: new Date(),
    originalFilename: 'cv.pdf',
  });
  const CVS: Array<[string, boolean, ReturnType<typeof cv> | null]> = [
    ['parsed', true, cv('SUCCEEDED', parsed)],
    ['parsed, with nothing in it', false, cv('SUCCEEDED', { role: 'Engineer', skills: [], experiences: [] })],
    ['parsed, with only links', false, cv('SUCCEEDED', { skills: ['https://ana.example/cv'], experiences: [] })],
    [
      'parsed, with empty HTML and the name only',
      false,
      cv('SUCCEEDED', {
        skills: ['Ana Morgan'],
        experiences: [{ title: '<p></p>', description: '<p>Ana Morgan</p>' }],
      }),
    ],
    ['parsed, with a job of one description', true, cv('SUCCEEDED', { experiences: [{ description: 'Ledgers' }] })],
    // The parse of the CV before it is not the CV of now.
    ['still processing', false, cv('PROCESSING', parsed)],
    ['failed', false, cv('FAILED', parsed)],
    ['none', false, null],
  ];

  // With the summaries on, the list reads the row with another select.
  describe.each([
    ['off', undefined],
    ['on', 'true'],
  ])('summaries %s', (_name, summaries) => {
    it.each(CVS)('CV %s: %s, as in the input of the agent', async (_cv, reads, cvImport) => {
      setSwitch('true', 'all');
      if (summaries) {
        process.env.CANDIDATE_AI_SUMMARIES_ENABLED = summaries;
        process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'all';
      }
      const { pool } = world({ cvImport });
      const item = (await pool.list('lead')).candidates.find(({ uid }) => uid === 'looking');
      expect(item).toMatchObject({ agentReadsCv: reads, hasCv: cvImport !== null });
      const candidate = await pool.candidateForAgent('lead', 'looking');
      expect(candidate && candidateInput(candidate, new Date()).source === 'cv').toBe(reads);
    });
  });

  describe('the answer is kept between two lists', () => {
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    const first = { ...cv('SUCCEEDED', parsed), uploadedAt: at(1), updatedAt: at(1) };
    const onlyLinks = { skills: ['https://ana.example/cv'], experiences: [] };
    const listTwice = async (change: object) => {
      setSwitch('true', 'all');
      const reads = jest.spyOn(summaryInput, 'readsCvText');
      const { pool, edit } = world({ cvImport: first });
      const answer = async () =>
        (await pool.list('lead')).candidates.find(({ uid }) => uid === 'looking')?.agentReadsCv;
      const before = await answer();
      const calls = reads.mock.calls.length;
      await edit('looking', change);
      const after = await answer();
      const more = reads.mock.calls.length - calls;
      reads.mockRestore();
      return { before, calls, after, more };
    };

    it('nothing changed: the CV is not redacted again', async () => {
      expect(await listTwice({})).toEqual({ before: true, calls: 1, after: true, more: 0 });
    });

    it.each([
      ['a new parse', { cvImport: { ...first, payload: onlyLinks, updatedAt: at(2) } }],
      ['a new upload that is still read', { cvImport: { ...first, status: 'PROCESSING', updatedAt: at(2) } }],
      ['another name', { name: 'Ana Lopez' }],
    ])('%s: asked again', async (_change, change) => {
      expect(await listTwice(change)).toMatchObject({ before: true, more: 1, after: 'name' in change });
    });

    it('the CV is removed', async () => {
      expect(await listTwice({ cvImport: null })).toMatchObject({ before: true, after: false });
    });
  });
});
