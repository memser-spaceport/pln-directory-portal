jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class {} }));
jest.mock('./github-activity', () => ({ readGithubActivity: jest.fn() }));
jest.mock('./website-check', () => ({ checkWebsite: jest.fn() }));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { DAY_IN_MS } from '../constants/time';
import { LISTED_PROJECT_WHERE } from '../projects/listed-project-where';
import { readGithubActivity } from './github-activity';
import { ProjectActivityService } from './project-activity.service';
import { checkWebsite } from './website-check';

const ago = (days: number) => new Date(Date.now() - days * DAY_IN_MS);
const github = (days: number | null, rest = {}) => ({
  outcome: days === null ? 'NO_LINK' : 'FOUND',
  lastActivityAt: days === null ? null : ago(days),
  allArchived: false,
  missing: [],
  repos: [],
  error: null,
  ...rest,
});
const claimed = (uid: string, rest = {}) => ({
  uid,
  projectLinks: [{ name: 'Repo', url: `https://github.com/acme/${uid}` }],
  createdAt: ago(1000),
  maintainingTeam: { name: 'Acme', status: 'ACTIVE' },
  activityAssessment: null,
  ...rest,
});
const listed = (name: string, status: string, proposal: string | null, rest = {}) => ({
  uid: name,
  name,
  status,
  logo: null,
  maintainingTeam: { uid: 't', name: 'Acme', status: 'ACTIVE' },
  activityAssessment: proposal && {
    proposal,
    reasons: [],
    evidence: null,
    decidedAt: null,
    decidedOnProposal: null,
    ...rest,
  },
});

function build(projects: any[] = []) {
  const prisma: any = {
    $queryRaw: jest.fn(),
    $transaction: jest.fn((run) => run(prisma)),
    project: {
      findMany: jest.fn(async () => projects),
      findFirst: jest.fn(async () => projects[0] ?? null),
      count: jest.fn(async () => projects.length),
      update: jest.fn(),
    },
    projectActivityAssessment: {
      createMany: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(async () => ({})),
      upsert: jest.fn(),
    },
    member: { findUnique: jest.fn(async () => ({ email: 'admin@example.com' })) },
  };
  const cache = { reset: jest.fn() };
  return { prisma, cache, service: new ProjectActivityService(prisma, cache as any) };
}
const stored = (prisma: any) =>
  Object.fromEntries(
    prisma.projectActivityAssessment.update.mock.calls.map(([{ where, data }]: any) => [where.projectUid, data])
  );

beforeEach(() => {
  process.env.GITHUB_API_KEY = 'test';
  (readGithubActivity as jest.Mock).mockReset().mockResolvedValue(github(10));
  (checkWebsite as jest.Mock)
    .mockReset()
    .mockResolvedValue({ signal: { state: 'OK', detail: 'Website works' }, failures: 0, failedAt: null, url: null });
});

describe('ProjectActivityService.run', () => {
  it('claims only listed projects without a live lease, under the lock', async () => {
    const { service, prisma } = build([claimed('a')]);
    await service.run();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const { where } = prisma.project.findMany.mock.calls[0][0];
    expect(where).toMatchObject(LISTED_PROJECT_WHERE);
    expect(where.NOT).toEqual([
      { activityAssessment: { is: { claimedAt: { gte: expect.any(Date) } } } },
      { activityAssessment: { is: { checkedAt: { gte: expect.any(Date) } } } },
    ]);
    expect(prisma.projectActivityAssessment.updateMany).toHaveBeenCalledWith({
      where: { projectUid: { in: ['a'] } },
      data: { claimedAt: expect.any(Date) },
    });
  });

  it('stores the proposal and evidence, clears the lease, and never writes the project', async () => {
    const { service, prisma } = build([claimed('live'), claimed('dead'), claimed('unknown')]);
    (readGithubActivity as jest.Mock).mockImplementation(async ([{ repo }]) =>
      github({ live: 10, dead: 800, unknown: 200 }[repo as string] ?? null)
    );
    expect(await service.run()).toEqual({
      checked: 3,
      active: 1,
      inactive: 1,
      unclassified: 1,
      failed: 0,
      autoClosed: 0,
    });
    const rows = stored(prisma);
    expect(rows.live).toMatchObject({
      proposal: 'ACTIVE',
      claimedAt: null,
      lastError: null,
      checkedAt: expect.any(Date),
    });
    expect(rows.dead).toMatchObject({ proposal: 'INACTIVE', score: 70 });
    expect(rows.dead.evidence.github.lastActivityAt).toEqual(expect.any(String));
    expect(rows.unknown).toMatchObject({ proposal: 'UNCLASSIFIED' });
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('keeps the earlier assessment when GitHub fails, and goes on with the rest', async () => {
    const { service, prisma } = build([claimed('limited'), claimed('fine')]);
    (readGithubActivity as jest.Mock).mockImplementation(async ([{ repo }]) =>
      repo === 'limited' ? github(null, { outcome: 'NOT_FOUND', error: 'GitHub answered 403' }) : github(10)
    );
    expect(await service.run()).toMatchObject({ checked: 1, failed: 1 });
    expect(stored(prisma).limited).toEqual({ lastError: 'GitHub answered 403', claimedAt: null });
    expect(stored(prisma).fine).toMatchObject({ proposal: 'ACTIVE' });
  });

  it('does not trust an old commit while another link is unread, but trusts a recent one', async () => {
    const { service, prisma } = build([claimed('old'), claimed('recent')]);
    (readGithubActivity as jest.Mock).mockImplementation(async ([{ repo }]) =>
      github(repo === 'old' ? 900 : 5, { error: 'GitHub timed out' })
    );
    await service.run();
    expect(stored(prisma).old).not.toHaveProperty('proposal');
    expect(stored(prisma).recent).toMatchObject({ proposal: 'ACTIVE' });
  });

  it('passes the counted website failures on and stores the new count', async () => {
    const failedAt = ago(7);
    const { service, prisma } = build([
      claimed('a', {
        projectLinks: [{ name: 'Site', url: 'https://atlas.example' }],
        maintainingTeam: { name: 'Acme', status: 'INACTIVE' },
        activityAssessment: { websiteFailures: 1, websiteFailedAt: failedAt },
      }),
    ]);
    (readGithubActivity as jest.Mock).mockResolvedValue(github(null));
    const now = new Date();
    (checkWebsite as jest.Mock).mockResolvedValue({
      signal: { state: 'DEAD', detail: 'x' },
      failures: 2,
      failedAt: now,
      url: 'https://atlas.example/',
    });
    await service.run();
    expect(checkWebsite).toHaveBeenCalledWith('https://atlas.example/', { failures: 1, failedAt }, expect.any(Date));
    expect(stored(prisma).a).toMatchObject({ proposal: 'INACTIVE', websiteFailures: 2, websiteFailedAt: now });
  });
});

describe('ProjectActivityService automatic closing', () => {
  const row = { proposal: 'INACTIVE', score: 80, decidedStatus: null, decidedAt: null };
  const setup = (status = 'ACTIVE', rest = {}) => {
    const built = build([claimed('a')]);
    built.prisma.project.findFirst.mockResolvedValue({ status, activityAssessment: { ...row, ...rest } });
    return built;
  };
  beforeEach(() => {
    process.env.PROJECT_ACTIVITY_AUTO_CLOSE_ENABLED = 'True';
    (readGithubActivity as jest.Mock).mockResolvedValue(github(900));
  });
  afterEach(() => {
    delete process.env.PROJECT_ACTIVITY_AUTO_CLOSE_ENABLED;
    delete process.env.PROJECT_ACTIVITY_AUTO_CLOSE_MIN_SCORE;
  });

  it('closes the project, records the rule as the decider and refreshes the lists once', async () => {
    const { service, prisma, cache } = setup();
    expect(await service.run()).toMatchObject({ inactive: 1, autoClosed: 1 });
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { uid: 'a' }, data: { status: 'INACTIVE' } });
    expect(prisma.projectActivityAssessment.update).toHaveBeenLastCalledWith({
      where: { projectUid: 'a' },
      data: {
        decidedStatus: 'INACTIVE',
        decidedOnProposal: 'INACTIVE',
        decidedAt: expect.any(Date),
        decidedByEmail: 'system',
        decisionNote: 'Closed automatically: 80% inactive',
      },
    });
    expect(cache.reset).toHaveBeenCalledTimes(1);
  });

  it.each<[string, string, object]>([
    ['the score is too low', 'ACTIVE', { score: 75 }],
    ['an admin kept the project active while the check ran', 'ACTIVE', { decidedStatus: 'ACTIVE', decidedAt: ago(0) }],
    ['the project is already inactive', 'INACTIVE', {}],
  ])('changes nothing when %s', async (_name, status, rest) => {
    const { service, prisma, cache } = setup(status, rest);
    expect(await service.run()).toMatchObject({ checked: 1, autoClosed: 0 });
    expect(prisma.project.update).not.toHaveBeenCalled();
    expect(cache.reset).not.toHaveBeenCalled();
  });

  it('is off unless switched on, and uses the configured minimum', async () => {
    process.env.PROJECT_ACTIVITY_AUTO_CLOSE_MIN_SCORE = '90';
    expect(await setup().service.run()).toMatchObject({ autoClosed: 0 });
    delete process.env.PROJECT_ACTIVITY_AUTO_CLOSE_MIN_SCORE;
    delete process.env.PROJECT_ACTIVITY_AUTO_CLOSE_ENABLED;
    const { service, prisma } = setup();
    expect(await service.run()).toMatchObject({ autoClosed: 0 });
    expect(prisma.project.update).not.toHaveBeenCalled();
  });
});

describe('ProjectActivityService.startRun', () => {
  it('returns before the run ends and refuses a second one meanwhile', async () => {
    const { service } = build([claimed('a')]);
    let finish: (value: unknown) => void = () => undefined;
    (readGithubActivity as jest.Mock).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    expect(await service.startRun()).toEqual({ started: true });
    await expect(service.startRun()).rejects.toBeInstanceOf(ConflictException);
    finish(github(10));
    await new Promise((resolve) => setImmediate(resolve));
    expect(await service.startRun()).toEqual({ started: true });
  });

  it('refuses when another instance holds every project', async () => {
    const { service, prisma } = build([]);
    prisma.project.count.mockResolvedValue(3);
    await expect(service.startRun()).rejects.toBeInstanceOf(ConflictException);
    prisma.project.count.mockResolvedValue(0);
    expect(await service.startRun()).toEqual({ started: true });
  });

  it('also checks projects that were checked a moment ago', async () => {
    const { service, prisma } = build([claimed('a')]);
    await service.startRun();
    expect(prisma.project.findMany.mock.calls[0][0].where.NOT).toHaveLength(1);
  });
});

describe('ProjectActivityService.list', () => {
  const PROJECTS = [
    listed('Revived', 'INACTIVE', 'ACTIVE'),
    listed('Silent', 'ACTIVE', 'INACTIVE'),
    listed('Kept', 'ACTIVE', 'INACTIVE', { decidedOnProposal: 'INACTIVE', decidedAt: ago(7), decidedStatus: 'ACTIVE' }),
    listed('Live', 'ACTIVE', 'ACTIVE'),
    listed('Unclear', 'ACTIVE', 'UNCLASSIFIED'),
    listed('Unchecked', 'ACTIVE', null),
  ];
  const names = async (view: any) =>
    (await build(PROJECTS).service.list({ view, page: 1, pageSize: 20 })).items.map(({ project }) => project.name);

  it('gives each view its projects', async () => {
    expect(await names('needs_review')).toEqual(['Revived', 'Silent']);
    expect(await names('inactive')).toEqual(['Revived']);
    expect(await names('active')).toEqual(['Silent', 'Kept', 'Live', 'Unclear', 'Unchecked']);
    expect(await names('unclassified')).toEqual(['Unclear', 'Unchecked']);
    expect(await names('all')).toHaveLength(6);
  });

  it('puts the highest score first and counts what the score closed', async () => {
    const { service } = build([
      listed('Low', 'ACTIVE', 'INACTIVE', { score: 55 }),
      listed('Unscored', 'ACTIVE', 'INACTIVE', { score: null }),
      listed('Closed', 'INACTIVE', 'INACTIVE', { score: 90, decidedAt: ago(1), decidedByEmail: 'system' }),
      listed('High', 'ACTIVE', 'INACTIVE', { score: 75 }),
    ]);
    const result = await service.list({ view: 'all', page: 1, pageSize: 20 });
    expect(result.items.map(({ project }) => project.name)).toEqual(['Closed', 'High', 'Low', 'Unscored']);
    expect(result.items[0]).toMatchObject({ score: 90, decision: { automatic: true } });
    expect(result).toMatchObject({ autoClosed: 1, autoClose: { enabled: false, minScore: 80 } });
  });

  it('counts every view whatever the page, and searches by name among listed projects', async () => {
    const { service, prisma } = build(PROJECTS);
    const result = await service.list({ view: 'active', q: 'x', page: 2, pageSize: 3 });
    expect(result.items.map(({ project }) => project.name)).toEqual(['Unclear', 'Unchecked']);
    expect(result.total).toBe(5);
    expect(result.counts).toEqual({ needs_review: 2, active: 5, inactive: 1, unclassified: 2, all: 6 });
    expect(prisma.project.findMany.mock.calls[0][0].where).toEqual({
      ...LISTED_PROJECT_WHERE,
      name: { contains: 'x', mode: 'insensitive' },
    });
  });
});

describe('ProjectActivityService.decide', () => {
  const project = (status: string, proposal: string | null) => ({
    uid: 'a',
    status,
    activityAssessment: proposal && { proposal },
  });

  it('sets the status, records the decision and refreshes the lists', async () => {
    const { service, prisma, cache } = build([project('ACTIVE', 'INACTIVE')]);
    expect(await service.decide('a', { status: 'INACTIVE', note: 'Repo moved' }, 'member-1')).toEqual({
      projectUid: 'a',
      status: 'INACTIVE',
    });
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { uid: 'a' }, data: { status: 'INACTIVE' } });
    expect(prisma.projectActivityAssessment.upsert.mock.calls[0][0].update).toEqual({
      decidedStatus: 'INACTIVE',
      decidedOnProposal: 'INACTIVE',
      decidedAt: expect.any(Date),
      decidedByEmail: 'admin@example.com',
      decisionNote: 'Repo moved',
    });
    expect(cache.reset).toHaveBeenCalledWith({ service: 'projects' });
  });

  it('keeps a project active without writing it', async () => {
    const { service, prisma } = build([project('ACTIVE', 'INACTIVE')]);
    await service.decide('a', { status: 'ACTIVE' }, 'member-1');
    expect(prisma.project.update).not.toHaveBeenCalled();
    expect(prisma.projectActivityAssessment.upsert).toHaveBeenCalled();
  });

  it('decides on a project that was never checked', async () => {
    const { service, prisma } = build([project('ACTIVE', null)]);
    await service.decide('a', { status: 'INACTIVE' });
    expect(prisma.projectActivityAssessment.upsert.mock.calls[0][0].create).toMatchObject({
      projectUid: 'a',
      decidedOnProposal: 'UNCLASSIFIED',
    });
  });

  it('answers 404 for an unknown or deleted project', async () => {
    const { service, prisma, cache } = build([]);
    await expect(service.decide('x', { status: 'INACTIVE' })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.project.findFirst.mock.calls[0][0].where).toEqual({ uid: 'x', isDeleted: false });
    expect(cache.reset).not.toHaveBeenCalled();
  });
});
