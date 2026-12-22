import { ConflictException } from '@nestjs/common';
// The AI SDK pulls an ESM-only dependency the jest runtime cannot parse; both collaborators are stubbed below.
jest.mock('./team-activity-ai.service', () => ({ TeamActivityAiService: class {} }));
jest.mock('../team-closure-review/team-closure-review.service', () => ({ TeamClosureReviewService: class {} }));
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));
jest.mock('./alive-signals', () => ({
  ...jest.requireActual('./alive-signals'),
  findAliveSignals: jest.fn(),
}));
jest.mock('./website-probe', () => ({
  ...jest.requireActual('./website-probe'),
  probeWebsite: jest.fn(),
}));

import { findAliveSignals } from './alive-signals';
import { probeWebsite } from './website-probe';
import { CLAIM_LEASE_MS, TeamActivityScorecardService } from './team-activity-scorecard.service';

const mockAlive = findAliveSignals as jest.Mock;
const mockProbe = probeWebsite as jest.Mock;
const DAY = 24 * 60 * 60 * 1000;

const probe = (outcome: string, extra: Record<string, unknown> = {}) => ({
  outcome,
  httpStatus: outcome === 'OK' ? 200 : null,
  finalUrl: null,
  matchedPhrase: null,
  ...extra,
});

const team = (uid: string, scorecard: Record<string, unknown> | null = null, extra: Record<string, unknown> = {}) => ({
  uid,
  name: `Team ${uid}`,
  website: `https://${uid}.io`,
  linkedinHandler: null,
  twitterHandler: null,
  shortDescription: null,
  activityScorecard: scorecard
    ? { score: null, website: null, consecutiveWebsiteFailures: 0, aiScoredAt: null, ...scorecard }
    : null,
  ...extra,
});

function setup(teams: ReturnType<typeof team>[]) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    team: {
      findMany: jest
        .fn()
        .mockResolvedValueOnce(
          teams.map((t) => ({ uid: t.uid, activityScorecard: t.activityScorecard ? { checkedAt: null } : null }))
        )
        .mockResolvedValueOnce(teams),
    },
    teamActivityScorecard: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
    teamActivityScorecard: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const ai = { score: jest.fn() };
  const closureReview = { routeActivityScore: jest.fn().mockResolvedValue('noop') };
  const service = new TeamActivityScorecardService(prisma as any, ai as any, closureReview as any);
  return { service, prisma, tx, ai, closureReview };
}

const updateFor = (prisma: ReturnType<typeof setup>['prisma'], uid: string) =>
  prisma.teamActivityScorecard.update.mock.calls.find((call: any[]) => call[0].where.teamUid === uid)?.[0].data;

describe('TeamActivityScorecardService.run', () => {
  const env = process.env;
  beforeEach(() => {
    process.env = { ...env };
    delete process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN;
    delete process.env.TEAM_ACTIVITY_RESCORE_DAYS;
    mockAlive.mockReset().mockResolvedValue(new Map());
    mockProbe.mockReset().mockResolvedValue(probe('OK'));
  });
  afterAll(() => {
    process.env = env;
  });

  it('claims under the advisory lock with a lease, skipping teams with an open Affinity candidate', async () => {
    const { service, tx } = setup([]);
    await service.run();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const where = tx.team.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('ACTIVE');
    expect(where.closureCandidates).toEqual({ none: { state: 'OPEN', source: 'AFFINITY' } });
    const leaseCutoff = where.OR[2].activityScorecard.is.claimedAt.lt as Date;
    expect(Date.now() - leaseCutoff.getTime()).toBeGreaterThanOrEqual(CLAIM_LEASE_MS - 1000);
  });

  it('claims never-checked teams first', async () => {
    const { service, tx, ai } = setup([]);
    tx.team.findMany.mockReset();
    tx.team.findMany
      .mockResolvedValueOnce([
        { uid: 'old', activityScorecard: { checkedAt: new Date('2026-01-01') } },
        { uid: 'new', activityScorecard: null },
      ])
      .mockResolvedValueOnce([]);
    ai.score.mockResolvedValue(null);
    await service.run();
    expect(tx.teamActivityScorecard.updateMany.mock.calls[0][0].where.teamUid.in).toEqual(['new', 'old']);
  });

  it('claims no L0 or Rejected team, and keeps teams with no access level', async () => {
    const { service, tx, ai } = setup([]);
    const result = await service.run();
    expect(tx.team.findMany.mock.calls[0][0].where.AND).toEqual([
      { OR: [{ accessLevel: null }, { accessLevel: { notIn: ['L0', 'Rejected'] } }] },
    ]);
    expect(result).toMatchObject({ claimed: 0, probed: 0, aiCalls: 0 });
    expect(mockProbe).not.toHaveBeenCalled();
    expect(ai.score).not.toHaveBeenCalled();
  });

  it('claims by priority first, then never checked, then the oldest check', async () => {
    const { service, tx, ai } = setup([]);
    tx.team.findMany.mockReset();
    tx.team.findMany
      .mockResolvedValueOnce([
        { uid: 'p5-new', priority: 5, activityScorecard: null },
        { uid: 'p1-old', priority: 1, activityScorecard: { checkedAt: new Date('2026-11-01') } },
        { uid: 'p99-new', priority: 99, activityScorecard: null },
        { uid: 'p5-old', priority: 5, activityScorecard: { checkedAt: new Date('2026-01-01') } },
      ])
      .mockResolvedValueOnce([]);
    ai.score.mockResolvedValue(null);
    await service.run();
    expect(tx.teamActivityScorecard.updateMany.mock.calls[0][0].where.teamUid.in).toEqual([
      'p1-old',
      'p5-new',
      'p5-old',
      'p99-new',
    ]);
  });

  it('makes AI calls in priority order before the tier order', async () => {
    process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN = '1';
    const { service, ai } = setup([team('a-p5', null, { priority: 5 }), team('b-p1', null, { priority: 1 })]);
    mockProbe.mockResolvedValue(probe('PARKED'));
    ai.score.mockResolvedValue(null);

    expect(await service.run()).toMatchObject({ aiEligible: 2, aiCalls: 1, overCap: 1 });
    expect(ai.score).toHaveBeenCalledTimes(1);
    expect(ai.score.mock.calls[0][0].name).toBe('Team b-p1');
  });

  it('still scores never-scored teams before rescores within one priority', async () => {
    process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN = '1';
    const { service, ai } = setup([
      team('a-rescore', { aiScoredAt: new Date(Date.now() - 31 * DAY) }, { priority: 5 }),
      team('b-new', null, { priority: 5 }),
    ]);
    ai.score.mockResolvedValue(null);

    await service.run();
    expect(ai.score.mock.calls[0][0].name).toBe('Team b-new');
  });

  it('settles an alive team with score 5 and makes no probe or AI call', async () => {
    const { service, prisma, ai, closureReview } = setup([team('t1', {})]);
    mockAlive.mockResolvedValue(new Map([['t1', { kind: 'news', at: new Date('2026-11-20T00:00:00Z') }]]));

    const result = await service.run();

    expect(result).toMatchObject({ claimed: 1, alive: 1, probed: 0, aiCalls: 0 });
    expect(mockProbe).not.toHaveBeenCalled();
    expect(ai.score).not.toHaveBeenCalled();
    expect(updateFor(prisma, 't1')).toMatchObject({
      score: 5,
      stage: 'ALIVE_SIGNAL',
      aliveSignal: { kind: 'news', at: '2026-11-20T00:00:00.000Z' },
      claimedAt: null,
    });
    expect(closureReview.routeActivityScore).toHaveBeenCalledWith('t1', expect.objectContaining({ score: 5 }));
  });

  it('does not make a team AI-eligible on one website failure when it was scored recently', async () => {
    const { service, prisma, ai } = setup([team('t1', { aiScoredAt: new Date(Date.now() - 5 * DAY), score: 10 })]);
    mockProbe.mockResolvedValue(probe('HTTP_ERROR', { httpStatus: 503 }));

    const result = await service.run();

    expect(result).toMatchObject({ probed: 1, aiEligible: 0, aiCalls: 0 });
    expect(ai.score).not.toHaveBeenCalled();
    expect(updateFor(prisma, 't1')).toMatchObject({ stage: 'WEBSITE', consecutiveWebsiteFailures: 1, claimedAt: null });
    expect(updateFor(prisma, 't1')).not.toHaveProperty('score');
  });

  it('makes a recently scored team eligible after two failures in a row', async () => {
    const { service, ai, closureReview } = setup([
      team('t1', { aiScoredAt: new Date(Date.now() - 5 * DAY), consecutiveWebsiteFailures: 1 }),
    ]);
    mockProbe.mockResolvedValue(probe('DNS_FAILURE'));
    ai.score.mockResolvedValue({ score: 70, summary: 's', evidence: [], model: 'm', usage: { costUsd: 0.02 } });

    const result = await service.run();

    expect(result).toMatchObject({ aiEligible: 1, aiCalls: 1, aiScored: 1, costUsd: 0.02 });
    expect(ai.score).toHaveBeenCalledWith(
      expect.objectContaining({ websiteProbe: expect.objectContaining({ outcome: 'DNS_FAILURE' }) })
    );
    expect(closureReview.routeActivityScore).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ score: 70, websiteOutcome: 'DNS_FAILURE' })
    );
  });

  it('does not rescore within the window when the suspicion is unchanged', async () => {
    const { service, ai } = setup([
      team('t1', {
        aiScoredAt: new Date(Date.now() - 10 * DAY),
        website: { outcome: 'PARKED', aiClass: 'parked' },
      }),
    ]);
    mockProbe.mockResolvedValue(probe('PARKED'));
    await service.run();
    expect(ai.score).not.toHaveBeenCalled();
  });

  it('scores a team with no alive signal and no recent AI score, storing evidence and usage', async () => {
    const { service, prisma, ai } = setup([team('t1', {})]);
    const evidence = [{ kind: 'NEWS_REPORT', strength: 'WEAK', url: 'https://x.io/a', date: null, quote: null }];
    ai.score.mockResolvedValue({ score: 40, summary: 'Quiet', evidence, model: 'gpt-4o', usage: { costUsd: 0.01 } });

    await service.run();

    expect(updateFor(prisma, 't1')).toMatchObject({
      score: 40,
      stage: 'AI',
      aiSummary: 'Quiet',
      aiEvidence: evidence,
      aiModel: 'gpt-4o',
      aiScoredAt: expect.any(Date),
      claimedAt: null,
    });
  });

  it('caps AI calls per run, suspicious teams first, and leaves the rest unscored', async () => {
    process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN = '1';
    const { service, prisma, ai } = setup([team('quiet', {}), team('parked', {})]);
    mockProbe.mockImplementation(async (url: string) => (url.includes('parked') ? probe('PARKED') : probe('OK')));
    ai.score.mockResolvedValue({ score: 60, summary: null, evidence: [], model: 'm', usage: null });

    const result = await service.run();

    expect(result).toMatchObject({ aiEligible: 2, aiCalls: 1, overCap: 1 });
    expect(ai.score).toHaveBeenCalledWith(expect.objectContaining({ name: 'Team parked' }));
    expect(updateFor(prisma, 'quiet')).toMatchObject({ stage: 'WEBSITE' });
    expect(updateFor(prisma, 'quiet')).not.toHaveProperty('score');
  });

  it('orders AI calls: new suspicion, never scored, suspicious rescore, other rescore', async () => {
    const old = new Date(Date.now() - 40 * DAY);
    const recent = new Date(Date.now() - DAY);
    mockProbe.mockImplementation(async (url: string) => (url.includes('parked') ? probe('PARKED') : probe('OK')));

    const scoredWithCap = async (cap: number) => {
      process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN = String(cap);
      const fresh = setup([
        team('rescore', { aiScoredAt: old }),
        team('parked-rescore', { aiScoredAt: old, website: { outcome: 'PARKED', aiClass: 'parked' } }),
        team('new-b', null),
        team('new-a', null),
        team('parked-changed', { aiScoredAt: recent, website: { outcome: 'OK', aiClass: 'ok' } }),
        team('parked-new', null),
      ]);
      fresh.ai.score.mockResolvedValue(null);
      await fresh.service.run();
      return fresh.ai.score.mock.calls.map(([input]: any[]) => input.name.replace('Team ', '')).sort();
    };

    expect(await scoredWithCap(2)).toEqual(['parked-changed', 'parked-new']);
    expect(await scoredWithCap(3)).toEqual(['new-a', 'parked-changed', 'parked-new']);
    expect(await scoredWithCap(4)).toEqual(['new-a', 'new-b', 'parked-changed', 'parked-new']);
    expect(await scoredWithCap(5)).toEqual(['new-a', 'new-b', 'parked-changed', 'parked-new', 'parked-rescore']);
  });

  it('does not let suspicious rescores block never-scored teams', async () => {
    process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN = '50';
    const ids = Array.from({ length: 50 }, (_, i) => i);
    const { service, ai } = setup([
      ...ids.map((i) =>
        team(`parked${i}`, { aiScoredAt: new Date(Date.now() - 31 * DAY), website: { aiClass: 'parked' } })
      ),
      ...ids.map((i) => team(`quiet${i}`, null)),
    ]);
    mockProbe.mockImplementation(async (url: string) => (url.includes('parked') ? probe('PARKED') : probe('OK')));
    ai.score.mockResolvedValue(null);

    const result = await service.run();

    expect(result).toMatchObject({ aiEligible: 100, aiCalls: 50, overCap: 50 });
    expect(ai.score.mock.calls.every(([input]: any[]) => input.name.startsWith('Team quiet'))).toBe(true);
  });

  it('makes 500 AI calls when no limit is set', async () => {
    const { service, ai } = setup(Array.from({ length: 600 }, (_, i) => team(`t${i}`, null)));
    ai.score.mockResolvedValue(null);
    expect(await service.run()).toMatchObject({ aiCalls: 500, overCap: 100 });
  });

  it('claims every team of a 2,125-team directory', async () => {
    const { service, tx } = setup(Array.from({ length: 2125 }, (_, i) => team(`t${i}`, null)));
    process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN = '0';
    expect(await service.run()).toMatchObject({ claimed: 2125 });
    expect(tx.teamActivityScorecard.updateMany.mock.calls[0][0].where.teamUid.in).toHaveLength(2125);
  });

  it('keeps the old score and aiScoredAt when the AI call fails', async () => {
    const { service, prisma, ai, closureReview } = setup([team('t1', { score: 30 })]);
    ai.score.mockResolvedValue(null);

    const result = await service.run();

    expect(result).toMatchObject({ aiCalls: 1, aiFailed: 1, aiScored: 0 });
    const data = updateFor(prisma, 't1');
    expect(data).not.toHaveProperty('score');
    expect(data).not.toHaveProperty('aiScoredAt');
    expect(closureReview.routeActivityScore).not.toHaveBeenCalled();
  });

  it('releases the claims when the run fails midway', async () => {
    const { service, prisma } = setup([team('t1', {})]);
    mockAlive.mockRejectedValue(new Error('db down'));

    await expect(service.run()).rejects.toThrow('db down');

    expect(prisma.teamActivityScorecard.updateMany).toHaveBeenCalledWith({
      where: { teamUid: { in: ['t1'] } },
      data: { claimedAt: null },
    });
  });

  it('does nothing when no team can be claimed', async () => {
    const { service, ai } = setup([]);
    expect(await service.run()).toMatchObject({ claimed: 0 });
    expect(ai.score).not.toHaveBeenCalled();
  });

  it('runs one team on demand', async () => {
    const { service, tx } = setup([]);
    await service.run({ teamUid: 'abc' });
    expect(tx.team.findMany.mock.calls[0][0].where.uid).toBe('abc');
  });

  it('refuses a second full run while one is active, and allows one again after it ends', async () => {
    const { service } = setup([team('t1', {})]);
    let release: (value: Map<string, unknown>) => void = () => undefined;
    mockAlive.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));

    expect(service.startFullRun()).toEqual({ started: true });
    expect(() => service.startFullRun()).toThrow(ConflictException);
    await expect(service.run()).rejects.toThrow(ConflictException);

    release(new Map());
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(service.startFullRun()).toEqual({ started: true });
  });

  it('runs a single team while a full run is active', async () => {
    const { service, tx } = setup([team('t1', {})]);
    mockAlive.mockReturnValueOnce(new Promise(() => undefined));
    service.startFullRun();
    tx.team.findMany.mockResolvedValue([]);
    await expect(service.run({ teamUid: 'abc' })).resolves.toMatchObject({ claimed: 0 });
    expect(tx.team.findMany.mock.calls.some(([args]: any[]) => args.where.uid === 'abc')).toBe(true);
  });
});

describe('TeamActivityScorecardService.list', () => {
  const row = (uid: string, score: number | null) => ({
    score,
    stage: 'AI',
    aliveSignal: null,
    website: null,
    consecutiveWebsiteFailures: 0,
    aiSummary: null,
    aiEvidence: null,
    aiModel: null,
    checkedAt: null,
    aiScoredAt: null,
    team: { uid, name: uid, status: 'ACTIVE', logo: null },
  });

  it('returns scored rows by score desc, then not-scored rows', async () => {
    const { service, prisma } = setup([]);
    prisma.teamActivityScorecard.count.mockResolvedValueOnce(3).mockResolvedValueOnce(1);
    prisma.teamActivityScorecard.findMany
      .mockResolvedValueOnce([row('a', 97), row('b', 60), row('c', 5)])
      .mockResolvedValueOnce([row('d', null)]);

    const result = await service.list({ sort: 'score', page: 1, pageSize: 10 });

    expect(result.items.map((item) => item.score)).toEqual([97, 60, 5, null]);
    expect(result.total).toBe(4);
    expect(prisma.teamActivityScorecard.findMany.mock.calls[0][0]).toMatchObject({
      where: { score: { not: null } },
      orderBy: [{ score: 'desc' }, { checkedAt: 'desc' }, { teamUid: 'asc' }],
      skip: 0,
      take: 10,
    });
    expect(prisma.teamActivityScorecard.findMany.mock.calls[1][0]).toMatchObject({
      where: { score: null },
      skip: 0,
      take: 7,
    });
  });

  it('offsets into not-scored rows on a later page', async () => {
    const { service, prisma } = setup([]);
    prisma.teamActivityScorecard.count.mockResolvedValueOnce(3).mockResolvedValueOnce(5);
    prisma.teamActivityScorecard.findMany.mockResolvedValueOnce([row('x', null)]);

    await service.list({ sort: 'score', page: 2, pageSize: 4 });

    expect(prisma.teamActivityScorecard.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.teamActivityScorecard.findMany.mock.calls[0][0]).toMatchObject({
      where: { score: null },
      skip: 1,
      take: 4,
    });
  });

  it('filters by name and minimum score', async () => {
    const { service, prisma } = setup([]);
    await service.list({ sort: 'score', page: 1, pageSize: 20, q: 'acme', minScore: 50 });
    expect(prisma.teamActivityScorecard.findMany.mock.calls[0][0].where).toEqual({
      team: { status: 'ACTIVE', name: { contains: 'acme', mode: 'insensitive' } },
      score: { gte: 50 },
    });
  });

  it('returns the configured automatic closure threshold', async () => {
    const { service } = setup([]);
    const previous = process.env.TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD;
    process.env.TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD = '90';
    try {
      const byScore = await service.list({ sort: 'score', page: 1, pageSize: 20 });
      const byCheck = await service.list({ sort: 'checkedAt', page: 1, pageSize: 20 });
      expect([byScore.autoConfirmThreshold, byCheck.autoConfirmThreshold]).toEqual([90, 90]);
    } finally {
      if (previous === undefined) delete process.env.TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD;
      else process.env.TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD = previous;
    }
  });
});
