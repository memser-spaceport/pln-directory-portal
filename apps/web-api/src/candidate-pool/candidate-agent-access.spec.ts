jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));

import { JobSearchStatus } from '@prisma/client';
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
  'title Co-Founder': [true, {}, { role: 'Co-Founder' }],
  'title Recruiter': [true, {}, { role: 'Recruiter' }],
  'title Hiring manager': [true, {}, { role: 'HIRING manager' }],
  'title Head of Talent': [true, {}, { role: 'Head of Talent' }],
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

function world() {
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
    })),
  ];
  const teamMemberRole = Object.entries(VIEWERS).flatMap(([memberUid, [, , role]]) =>
    role ? [{ memberUid, teamUid: 't-acme', teamLead: false, role: null, endDate: null, ...role }] : []
  );
  const prisma = new InMemoryPrisma({
    member: members,
    team: [
      team('t-acme', 'ACTIVE', 'PL Portfolio'),
      team('t-gone', 'INACTIVE', 'PL Portfolio'),
      team('t-out', 'ACTIVE', 'Other'),
    ],
    teamMemberRole,
    jobOpening: [],
  }).client() as never;
  const findMemberByEmail = jest.fn(async (email: string) => members.find((member) => member.uid === email) ?? null);
  const isEnabled = jest.fn().mockResolvedValue(true);
  const pool = new CandidatePoolService(
    prisma,
    { findMemberByEmail } as never,
    {} as never,
    {} as never,
    { isEnabled } as never
  );
  return { pool, findMemberByEmail, isEnabled, teamMemberRole };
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
  ])('switch %s: nobody, and nothing is read', async (_name, enabled, uids) => {
    setSwitch(enabled, uids);
    const { pool, findMemberByEmail } = world();
    await expect(pool.candidateForAgent('admin', 'looking')).resolves.toBeNull();
    expect(findMemberByEmail).not.toHaveBeenCalled();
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
