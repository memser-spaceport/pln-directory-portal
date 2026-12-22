import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
jest.mock('../team-activity-scorecard/alive-signals', () => ({
  ...jest.requireActual('../team-activity-scorecard/alive-signals'),
  findAliveSignals: jest.fn(),
}));
import { TeamClosureCandidateState, TeamStatus } from '@prisma/client';
import { TeamClosureReviewService, isTeamClosureReviewJobEnabled } from './team-closure-review.service';
import { closureKeywords, detectClosureSignals } from './team-closure-signals';
import { ActivityEvidenceItem } from './team-activity-routing';
import { findAliveSignals } from '../team-activity-scorecard/alive-signals';

const mockAlive = findAliveSignals as jest.Mock;

const company = (teamUid: string, overrides: Record<string, unknown> = {}) => ({
  uid: `ac-${teamUid}`,
  affinityOrgId: `org-${teamUid}`,
  name: `Company ${teamUid}`,
  dealStatus: 'Dead',
  tags: [],
  exitDate: null,
  lastContactAt: null,
  kpiListStatus: null,
  pulledAt: new Date('2026-12-01T00:00:00Z'),
  teamUid,
  ...overrides,
});

const hashOf = (overrides: Record<string, unknown> = {}) =>
  (detectClosureSignals(company('x', overrides) as any, closureKeywords({})) as { evidenceHash: string }).evidenceHash;

const candidateRow = (overrides: Record<string, unknown> = {}) => ({
  uid: 'cand-1',
  state: TeamClosureCandidateState.CONFIRMED,
  signals: [],
  evidence: {},
  detectedAt: new Date(),
  reviewedAt: new Date(),
  reviewedByEmail: 'admin@example.com',
  reviewNote: null,
  team: { uid: 'team-1', name: 'Team 1', status: TeamStatus.INACTIVE, logo: null },
  ...overrides,
});

function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    affinityCompany: { findMany: jest.fn().mockResolvedValue([]) },
    teamClosureCandidate: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue(candidateRow()),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    team: {
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue({ status: TeamStatus.ACTIVE }),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
    teamClosureCandidate: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    member: { findUnique: jest.fn().mockResolvedValue({ email: 'admin@example.com' }) },
  };
  const cacheService = { reset: jest.fn().mockResolvedValue(undefined) };
  const service = new TeamClosureReviewService(prisma as any, cacheService as any);
  return { service, prisma, tx, cacheService };
}

describe('TeamClosureReviewService', () => {
  const env = process.env;
  beforeEach(() => {
    process.env = { ...env };
    delete process.env.TEAM_CLOSURE_KEYWORDS;
    delete process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED;
    delete process.env.TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD;
    delete process.env.TEAM_ACTIVITY_REVIEW_THRESHOLD;
    delete process.env.TEAM_ACTIVITY_DISMISS_COOLDOWN_DAYS;
    delete process.env.TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED;
    delete process.env.TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE;
    mockAlive.mockReset().mockResolvedValue(new Map());
  });
  afterAll(() => {
    process.env = env;
  });

  describe('runReview', () => {
    it('takes the advisory lock and reads only active teams with an Affinity link', async () => {
      const { service, tx } = setup();
      await service.runReview();
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(tx.affinityCompany.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { teamUid: { not: null }, team: { status: TeamStatus.ACTIVE } } })
      );
    });

    it('creates an OPEN candidate with evidence and never touches the team', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1'), company('t2', { dealStatus: 'Portfolio' })]);

      const result = await service.runReview();

      expect(result).toEqual({
        scanned: 2,
        matched: 1,
        created: 1,
        refreshed: 0,
        skippedReviewed: 0,
        autoConfirmed: 0,
        staleClosed: 0,
        notCheckedDismissed: 0,
        deadSiteClosed: 0,
      });
      expect(tx.teamClosureCandidate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          teamUid: 't1',
          affinityCompanyUid: 'ac-t1',
          evidenceHash: hashOf(),
          signals: [{ type: 'keyword', field: 'dealStatus', value: 'Dead', keyword: 'dead' }],
          evidence: expect.objectContaining({ dealStatus: 'Dead', affinityOrgId: 'org-t1' }),
        }),
      });
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('refreshes an existing OPEN candidate instead of duplicating it', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Defunct' })]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 'open-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.OPEN,
          source: 'AFFINITY',
          evidenceHash: hashOf(),
        },
      ]);

      const result = await service.runReview();

      expect(result.refreshed).toBe(1);
      expect(result.created).toBe(0);
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { uid: 'open-1' } })
      );
    });

    it('leaves an OPEN candidate alone when its evidence is unchanged', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 'open-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.OPEN,
          source: 'AFFINITY',
          evidenceHash: hashOf(),
        },
      ]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 0, refreshed: 0 });
      expect(tx.teamClosureCandidate.update).not.toHaveBeenCalled();
    });

    it('does not flag a dismissed team again on the same evidence', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 'd-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'AFFINITY',
          evidenceHash: hashOf(),
        },
      ]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 0, skippedReviewed: 1 });
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
    });

    it('flags a dismissed team again when its evidence changes', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Dissolved' })]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 'd-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'AFFINITY',
          evidenceHash: hashOf(),
        },
      ]);

      const result = await service.runReview();

      expect(result.created).toBe(1);
    });

    it('compares against the latest reviewed candidate only', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      // ordered detectedAt desc: the newest review was on different evidence
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 'd-2',
          teamUid: 't1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'AFFINITY',
          evidenceHash: 'other',
        },
        {
          uid: 'd-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'AFFINITY',
          evidenceHash: hashOf(),
        },
      ]);

      const result = await service.runReview();

      expect(result.created).toBe(1);
    });
  });

  describe('confirm', () => {
    it('marks the team INACTIVE without touching its access level and resets the teams cache', async () => {
      const { service, tx, cacheService } = setup();
      tx.teamClosureCandidate.findUnique.mockResolvedValue({
        uid: 'cand-1',
        teamUid: 'team-1',
        state: TeamClosureCandidateState.OPEN,
      });

      const result = await service.confirm('cand-1', 'member-1');

      expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 'team-1' }, data: { status: TeamStatus.INACTIVE } });
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { uid: 'cand-1' },
          data: expect.objectContaining({
            state: TeamClosureCandidateState.CONFIRMED,
            reviewedByEmail: 'admin@example.com',
            reviewedAt: expect.any(Date),
          }),
        })
      );
      expect(cacheService.reset).toHaveBeenCalledTimes(1);
      expect(cacheService.reset).toHaveBeenCalledWith({ service: 'teams' });
      expect(result.team).toEqual({ uid: 'team-1', name: 'Team 1', status: TeamStatus.INACTIVE, logoUrl: null });
    });

    it('refuses a candidate that is not open with 409 and leaves the team unchanged', async () => {
      const { service, tx, cacheService } = setup();
      tx.teamClosureCandidate.findUnique.mockResolvedValue({
        uid: 'cand-1',
        teamUid: 'team-1',
        state: TeamClosureCandidateState.DISMISSED,
      });

      await expect(service.confirm('cand-1', 'member-1')).rejects.toBeInstanceOf(ConflictException);
      expect(tx.team.update).not.toHaveBeenCalled();
      expect(cacheService.reset).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown candidate', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findUnique.mockResolvedValue(null);
      await expect(service.confirm('nope')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('dismiss', () => {
    it('keeps the team and stores the note', async () => {
      const { service, tx, cacheService } = setup();
      tx.teamClosureCandidate.findUnique.mockResolvedValue({
        uid: 'cand-1',
        teamUid: 'team-1',
        state: TeamClosureCandidateState.OPEN,
      });

      await service.dismiss('cand-1', 'member-1', '  Rebranded, still operating ');

      expect(tx.team.update).not.toHaveBeenCalled();
      expect(cacheService.reset).not.toHaveBeenCalled();
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: TeamClosureCandidateState.DISMISSED,
            reviewNote: 'Rebranded, still operating',
          }),
        })
      );
    });

    it('refuses a candidate that is already confirmed', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findUnique.mockResolvedValue({
        uid: 'cand-1',
        teamUid: 'team-1',
        state: TeamClosureCandidateState.CONFIRMED,
      });
      await expect(service.dismiss('cand-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('list', () => {
    it('filters by state and paginates', async () => {
      const { service, prisma } = setup();
      prisma.teamClosureCandidate.findMany.mockResolvedValue([candidateRow({ state: 'OPEN' })]);
      prisma.teamClosureCandidate.count.mockResolvedValue(21);

      const result = await service.list({ state: TeamClosureCandidateState.OPEN, page: 2, pageSize: 20 });

      expect(prisma.teamClosureCandidate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { state: 'OPEN' }, skip: 20, take: 20 })
      );
      expect(result).toMatchObject({ total: 21, page: 2, pageSize: 20 });
      expect(result.items[0].team.logoUrl).toBeNull();
    });
  });

  describe('runReview auto-confirm and stale close (LAB-3567)', () => {
    it('keeps a deal-status match OPEN and the team untouched while auto-confirm is off', async () => {
      const { service, tx, cacheService } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Portfolio - Inactive' })]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 1, autoConfirmed: 0 });
      expect(tx.teamClosureCandidate.create.mock.calls[0][0].data.state).toBeUndefined();
      expect(tx.team.update).not.toHaveBeenCalled();
      expect(cacheService.reset).not.toHaveBeenCalled();
    });

    it('closes the team automatically on a deal-status match while auto-confirm is on', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx, cacheService } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Portfolio - Inactive' })]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 0, autoConfirmed: 1 });
      expect(tx.teamClosureCandidate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          teamUid: 't1',
          source: 'AFFINITY',
          state: TeamClosureCandidateState.CONFIRMED,
          autoConfirmed: true,
          reviewedByEmail: 'system',
        }),
      });
      expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 't1' }, data: { status: TeamStatus.INACTIVE } });
      expect(cacheService.reset).toHaveBeenCalledTimes(1);
    });

    it('converts an existing OPEN Affinity candidate when auto-confirm is turned on', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      const hash = hashOf({ dealStatus: 'Portfolio - Inactive' });
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Portfolio - Inactive' })]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        { uid: 'open-1', teamUid: 't1', state: TeamClosureCandidateState.OPEN, source: 'AFFINITY', evidenceHash: hash },
      ]);

      const result = await service.runReview();

      expect(result.autoConfirmed).toBe(1);
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith({
        where: { uid: 'open-1' },
        data: expect.objectContaining({ state: TeamClosureCandidateState.CONFIRMED, autoConfirmed: true }),
      });
      expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 't1' }, data: { status: TeamStatus.INACTIVE } });
    });

    it('leaves a tag-only match for an admin even with auto-confirm on', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Portfolio', tags: ['Defunct'] })]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 1, autoConfirmed: 0 });
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('does not close a reactivated team again on the same evidence', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      const hash = hashOf({ dealStatus: 'Portfolio - Inactive' });
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Portfolio - Inactive' })]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 'r-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.REACTIVATED,
          source: 'AFFINITY',
          evidenceHash: hash,
        },
      ]);

      const result = await service.runReview();

      expect(result).toMatchObject({ skippedReviewed: 1, autoConfirmed: 0 });
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('ignores reviewed scorecard candidates when comparing Affinity evidence', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 's-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'ACTIVITY_SCORECARD',
          evidenceHash: 'x',
        },
        {
          uid: 'd-1',
          teamUid: 't1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'AFFINITY',
          evidenceHash: hashOf(),
        },
      ]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 0, skippedReviewed: 1 });
    });

    it('replaces an OPEN scorecard candidate with the Affinity decision', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 's-open',
          teamUid: 't1',
          state: TeamClosureCandidateState.OPEN,
          source: 'ACTIVITY_SCORECARD',
          evidenceHash: 'x',
        },
      ]);

      const result = await service.runReview();

      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith({
        where: { uid: 's-open' },
        data: expect.objectContaining({ state: TeamClosureCandidateState.DISMISSED, reviewedByEmail: 'system' }),
      });
      expect(result).toMatchObject({ created: 1, staleClosed: 1 });
    });

    it('dismisses, as the system, open Affinity candidates whose evidence is gone and never touches the team', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      tx.teamClosureCandidate.updateMany.mockResolvedValue({ count: 2 });

      const result = await service.runReview();

      expect(tx.teamClosureCandidate.updateMany).toHaveBeenCalledWith({
        where: {
          state: TeamClosureCandidateState.OPEN,
          source: 'AFFINITY',
          team: { status: TeamStatus.ACTIVE },
          teamUid: { notIn: ['t1'] },
        },
        data: expect.objectContaining({
          state: TeamClosureCandidateState.DISMISSED,
          reviewedByEmail: 'system',
          reviewNote: 'Affinity evidence no longer present',
        }),
      });
      expect(result.staleClosed).toBe(2);
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('stale-closes every open Affinity candidate when nothing matches', async () => {
      const { service, tx } = setup();
      await service.runReview();
      expect(tx.teamClosureCandidate.updateMany.mock.calls[0][0].where).not.toHaveProperty('teamUid');
    });
  });

  describe('runReview scorecard steps (LAB-3741)', () => {
    const openRow = (uid: string, teamUid: string, priority: number, overrides: Record<string, unknown> = {}) => ({
      uid,
      teamUid,
      score: 88,
      team: {
        priority,
        isFund: false,
        activityScorecard: { consecutiveWebsiteFailures: 2, website: { outcome: 'DNS_FAILURE' } },
      },
      ...overrides,
    });
    let logSpy: jest.SpyInstance;
    beforeEach(() => {
      logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    });
    afterEach(() => logSpy.mockRestore());

    it('dismisses, as the system, open scorecard candidates of L0 and Rejected teams only', async () => {
      const { service, prisma, cacheService } = setup();
      prisma.teamClosureCandidate.updateMany.mockResolvedValue({ count: 2 });

      const result = await service.runReview();

      expect(prisma.teamClosureCandidate.updateMany).toHaveBeenCalledWith({
        where: { state: 'OPEN', source: 'ACTIVITY_SCORECARD', team: { accessLevel: { in: ['L0', 'Rejected'] } } },
        data: expect.objectContaining({
          state: TeamClosureCandidateState.DISMISSED,
          reviewedByEmail: 'system',
          reviewNote: 'Team access level is not checked (L0 or Rejected)',
        }),
      });
      expect(result).toMatchObject({ notCheckedDismissed: 2, deadSiteClosed: 0 });
      expect(cacheService.reset).not.toHaveBeenCalled();
    });

    it('changes nothing on a second run', async () => {
      const { service } = setup();
      expect(await service.runReview()).toMatchObject({ notCheckedDismissed: 0, deadSiteClosed: 0 });
    });

    it('does not check open candidates against the dead-website rule while it is off', async () => {
      const { service, prisma } = setup();
      await service.runReview();
      expect(prisma.teamClosureCandidate.findMany).not.toHaveBeenCalled();
      expect(mockAlive).not.toHaveBeenCalled();
    });

    it('closes matching open candidates from stored data, keeping priority 1–3 teams for review', async () => {
      process.env.TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, prisma, tx, cacheService } = setup();
      prisma.teamClosureCandidate.findMany
        .mockResolvedValueOnce([openRow('c-99', 't-99', 99), openRow('c-3', 't-3', 3)])
        .mockResolvedValueOnce([]);
      tx.teamClosureCandidate.findUnique.mockResolvedValue({
        state: TeamClosureCandidateState.OPEN,
        signals: { type: 'activity', strongUrls: [], websiteOutcome: 'DNS_FAILURE' },
        team: { status: TeamStatus.ACTIVE },
      });

      const result = await service.runReview();

      expect(prisma.teamClosureCandidate.findMany.mock.calls[0][0].where).toMatchObject({
        state: 'OPEN',
        source: 'ACTIVITY_SCORECARD',
        score: { gte: 80 },
      });
      expect(mockAlive).toHaveBeenCalledWith(prisma, ['t-99'], expect.any(Date), 365);
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledTimes(1);
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith({
        where: { uid: 'c-99' },
        data: expect.objectContaining({
          state: TeamClosureCandidateState.CONFIRMED,
          autoConfirmed: true,
          reviewedByEmail: 'system',
          signals: {
            type: 'activity',
            strongUrls: [],
            websiteOutcome: 'DNS_FAILURE',
            rule: 'dead_site',
            score: 88,
            consecutiveWebsiteFailures: 2,
            priority: 99,
            aliveWindowDays: 365,
          },
        }),
      });
      expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 't-99' }, data: { status: TeamStatus.INACTIVE } });
      expect(result.deadSiteClosed).toBe(1);
      expect(cacheService.reset).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith(
        'Team auto-closed from activity score: team=t-99 rule=dead_site score=88 failures=2 website=DNS_FAILURE priority=99'
      );
    });

    it('keeps candidates of teams with an alive signal, an admin decision or a failed lookup', async () => {
      process.env.TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, prisma, tx } = setup();
      prisma.teamClosureCandidate.findMany
        .mockResolvedValueOnce([openRow('c-a', 't-alive', 5), openRow('c-k', 't-kept', 5)])
        .mockResolvedValueOnce([
          { teamUid: 't-kept', source: 'ACTIVITY_SCORECARD', state: 'DISMISSED', reviewedByEmail: 'a@x.io' },
        ]);
      mockAlive.mockResolvedValue(new Map([['t-alive', { kind: 'job', at: new Date() }]]));

      expect((await service.runReview()).deadSiteClosed).toBe(0);
      expect(mockAlive).toHaveBeenCalledWith(prisma, ['t-alive'], expect.any(Date), 365);
      expect(tx.team.update).not.toHaveBeenCalled();

      prisma.teamClosureCandidate.findMany.mockReset().mockResolvedValueOnce([openRow('c-x', 't-x', 5)]);
      prisma.teamClosureCandidate.findMany.mockResolvedValueOnce([]);
      mockAlive.mockRejectedValue(new Error('timeout'));
      const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      expect((await service.runReview()).deadSiteClosed).toBe(0);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('timeout'));
      errorSpy.mockRestore();
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('skips a candidate that was decided while the run was working', async () => {
      process.env.TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, prisma, tx } = setup();
      prisma.teamClosureCandidate.findMany.mockResolvedValueOnce([openRow('c-1', 't-1', 5)]).mockResolvedValueOnce([]);
      tx.teamClosureCandidate.findUnique.mockResolvedValue({
        state: TeamClosureCandidateState.DISMISSED,
        signals: {},
        team: { status: TeamStatus.ACTIVE },
      });
      expect((await service.runReview()).deadSiteClosed).toBe(0);
      expect(tx.team.update).not.toHaveBeenCalled();
    });
  });

  describe('reactivate', () => {
    it.each([false, true])(
      'sets the team ACTIVE and records the reversal (autoConfirmed=%s)',
      async (autoConfirmed) => {
        const { service, tx, cacheService } = setup();
        tx.teamClosureCandidate.findUnique.mockResolvedValue({
          uid: 'cand-1',
          teamUid: 'team-1',
          state: TeamClosureCandidateState.CONFIRMED,
          autoConfirmed,
        });

        await service.reactivate('cand-1', 'member-1', 'Still operating');

        expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 'team-1' }, data: { status: TeamStatus.ACTIVE } });
        expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { uid: 'cand-1' },
            data: expect.objectContaining({
              state: TeamClosureCandidateState.REACTIVATED,
              reactivatedByEmail: 'admin@example.com',
              reactivatedAt: expect.any(Date),
              reviewNote: 'Still operating',
            }),
          })
        );
        expect(cacheService.reset).toHaveBeenCalledWith({ service: 'teams' });
      }
    );

    it('refuses an OPEN candidate with 409 and leaves the team unchanged', async () => {
      const { service, tx, cacheService } = setup();
      tx.teamClosureCandidate.findUnique.mockResolvedValue({
        uid: 'cand-1',
        teamUid: 'team-1',
        state: TeamClosureCandidateState.OPEN,
      });

      await expect(service.reactivate('cand-1')).rejects.toBeInstanceOf(ConflictException);
      expect(tx.team.update).not.toHaveBeenCalled();
      expect(cacheService.reset).not.toHaveBeenCalled();
    });
  });

  describe('stats', () => {
    it('counts outcomes by source and path without team or member details', async () => {
      const { service, prisma } = setup();
      prisma.teamClosureCandidate.groupBy.mockResolvedValue([
        { source: 'AFFINITY', state: 'CONFIRMED', autoConfirmed: true, reviewedByEmail: 'system', _count: { _all: 1 } },
        {
          source: 'AFFINITY',
          state: 'CONFIRMED',
          autoConfirmed: false,
          reviewedByEmail: 'a@x.io',
          _count: { _all: 2 },
        },
        {
          source: 'AFFINITY',
          state: 'DISMISSED',
          autoConfirmed: false,
          reviewedByEmail: 'system',
          _count: { _all: 3 },
        },
        {
          source: 'AFFINITY',
          state: 'DISMISSED',
          autoConfirmed: false,
          reviewedByEmail: 'a@x.io',
          _count: { _all: 4 },
        },
        {
          source: 'AFFINITY',
          state: 'REACTIVATED',
          autoConfirmed: true,
          reviewedByEmail: 'system',
          _count: { _all: 5 },
        },
        {
          source: 'ACTIVITY_SCORECARD',
          state: 'OPEN',
          autoConfirmed: false,
          reviewedByEmail: null,
          _count: { _all: 2 },
        },
      ]);

      const result = await service.stats();

      expect(result).toEqual({
        AFFINITY: {
          open: 0,
          adminConfirmed: 2,
          autoConfirmed: 1,
          adminDismissed: 4,
          systemDismissed: 3,
          reactivated: 5,
        },
        ACTIVITY_SCORECARD: {
          open: 2,
          adminConfirmed: 0,
          autoConfirmed: 0,
          adminDismissed: 0,
          systemDismissed: 0,
          reactivated: 0,
        },
      });
      expect(JSON.stringify(result)).not.toMatch(/@|uid|name/);
    });
  });

  describe('list search and sort', () => {
    it('matches part of the team name in any case', async () => {
      const { service, prisma } = setup();
      await service.list({ state: TeamClosureCandidateState.OPEN, q: 'mosa', page: 1, pageSize: 20 });
      const where = { state: 'OPEN', team: { name: { contains: 'mosa', mode: 'insensitive' } } };
      expect(prisma.teamClosureCandidate.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
      expect(prisma.teamClosureCandidate.count).toHaveBeenCalledWith({ where });
    });

    it('sorts newest first by default, and by score with Affinity candidates last', async () => {
      const { service, prisma } = setup();
      await service.list({ state: TeamClosureCandidateState.OPEN, page: 1, pageSize: 20 });
      await service.list({ state: TeamClosureCandidateState.OPEN, sort: 'score', page: 1, pageSize: 20 });
      const orders = prisma.teamClosureCandidate.findMany.mock.calls.map(([args]: any[]) => args.orderBy);
      expect(orders).toEqual([
        [{ detectedAt: 'desc' }, { uid: 'asc' }],
        [{ source: 'desc' }, { score: 'desc' }, { detectedAt: 'desc' }, { uid: 'asc' }],
      ]);
    });
  });

  describe('list by team priority (LAB-3741)', () => {
    it('sorts by priority, then score with Affinity candidates last, then newest', async () => {
      const { service, prisma } = setup();
      await service.list({ state: TeamClosureCandidateState.OPEN, sort: 'priority', page: 1, pageSize: 20 });
      expect(prisma.teamClosureCandidate.findMany.mock.calls[0][0].orderBy).toEqual([
        { team: { priority: 'asc' } },
        { source: 'desc' },
        { score: 'desc' },
        { detectedAt: 'desc' },
        { uid: 'asc' },
      ]);
    });

    it('filters by one priority, together with the name search', async () => {
      const { service, prisma } = setup();
      await service.list({ state: TeamClosureCandidateState.OPEN, priority: 3, q: 'mosa', page: 1, pageSize: 20 });
      const where = { state: 'OPEN', team: { name: { contains: 'mosa', mode: 'insensitive' }, priority: 3 } };
      expect(prisma.teamClosureCandidate.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
      expect(prisma.teamClosureCandidate.count).toHaveBeenCalledWith({ where });
    });

    it('returns no items and a total of 0 when no candidate has the priority', async () => {
      const { service } = setup();
      expect(await service.list({ state: TeamClosureCandidateState.OPEN, priority: 3, page: 1, pageSize: 20 })).toEqual(
        { items: [], total: 0, page: 1, pageSize: 20 }
      );
    });

    it('returns the team priority on each item', async () => {
      const { service, prisma } = setup();
      prisma.teamClosureCandidate.findMany.mockResolvedValue([
        candidateRow({
          source: 'ACTIVITY_SCORECARD',
          score: 80,
          autoConfirmed: false,
          reactivatedAt: null,
          reactivatedByEmail: null,
          team: { uid: 'team-1', name: 'Team 1', status: TeamStatus.ACTIVE, priority: 2, logo: null },
        }),
      ]);
      prisma.teamClosureCandidate.count.mockResolvedValue(1);
      const result = await service.list({ state: TeamClosureCandidateState.OPEN, page: 1, pageSize: 20 });
      expect(result.items[0].team).toEqual({
        uid: 'team-1',
        name: 'Team 1',
        status: TeamStatus.ACTIVE,
        priority: 2,
        logoUrl: null,
      });
    });
  });

  describe('list source filter', () => {
    it('filters by source when given', async () => {
      const { service, prisma } = setup();
      await service.list({
        state: TeamClosureCandidateState.OPEN,
        source: 'ACTIVITY_SCORECARD' as any,
        page: 1,
        pageSize: 20,
      });
      expect(prisma.teamClosureCandidate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { state: 'OPEN', source: 'ACTIVITY_SCORECARD' } })
      );
    });
  });

  describe('routeActivityScore (LAB-3567)', () => {
    const strong: ActivityEvidenceItem = {
      kind: 'OFFICIAL_ANNOUNCEMENT',
      strength: 'STRONG',
      url: 'https://blog.example.com/we-are-shutting-down',
      date: '2026-10-01',
      quote: 'We are shutting down',
    };
    const weak: ActivityEvidenceItem = {
      kind: 'WEBSITE_DOWN',
      strength: 'WEAK',
      url: null,
      date: null,
      quote: null,
    };
    const input = (score: number | null, evidence: ActivityEvidenceItem[] = [strong]) => ({
      score,
      summary: 'summary',
      evidence,
      websiteOutcome: 'OK',
    });
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    it('closes the team at 96 with strong evidence while auto-confirm is on', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx, cacheService } = setup();

      const outcome = await service.routeActivityScore('t1', input(96));

      expect(outcome).toBe('auto_confirmed');
      expect(tx.teamClosureCandidate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          teamUid: 't1',
          source: 'ACTIVITY_SCORECARD',
          score: 96,
          state: TeamClosureCandidateState.CONFIRMED,
          autoConfirmed: true,
        }),
      });
      expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 't1' }, data: { status: TeamStatus.INACTIVE } });
      expect(cacheService.reset).toHaveBeenCalledTimes(1);
    });

    it('opens a review candidate at 96 with strong evidence while auto-confirm is off', async () => {
      const { service, tx } = setup();
      expect(await service.routeActivityScore('t1', input(96))).toBe('opened');
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('opens a review candidate at exactly 95', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      expect(await service.routeActivityScore('t1', input(95))).toBe('opened');
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('opens a review candidate at 97 with only weak evidence', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      expect(await service.routeActivityScore('t1', input(97, [weak]))).toBe('opened');
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('does not trust a strong label without a URL', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      expect(await service.routeActivityScore('t1', input(99, [{ ...strong, url: null }]))).toBe('opened');
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('opens a review candidate at 94 and keeps the team', async () => {
      const { service, tx } = setup();
      expect(await service.routeActivityScore('t1', input(94))).toBe('opened');
      expect(tx.teamClosureCandidate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ score: 94, source: 'ACTIVITY_SCORECARD' }),
      });
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('creates nothing for a low score', async () => {
      const { service, tx } = setup();
      expect(await service.routeActivityScore('t1', input(20))).toBe('noop');
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
    });

    it('does nothing without a score', async () => {
      const { service, prisma } = setup();
      expect(await service.routeActivityScore('t1', input(null))).toBe('noop');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('does nothing for a team that is not ACTIVE', async () => {
      const { service, tx } = setup();
      tx.team.findUnique.mockResolvedValue({ status: TeamStatus.INACTIVE });
      expect(await service.routeActivityScore('t1', input(80))).toBe('noop');
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
    });

    it('does not add a second open candidate next to an Affinity one', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        { uid: 'a-1', state: TeamClosureCandidateState.OPEN, source: 'AFFINITY', signals: [] },
      ]);
      expect(await service.routeActivityScore('t1', input(80))).toBe('noop');
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
      expect(tx.teamClosureCandidate.update).not.toHaveBeenCalled();
    });

    it('refreshes an open scorecard candidate', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        { uid: 's-1', state: TeamClosureCandidateState.OPEN, source: 'ACTIVITY_SCORECARD', signals: {} },
      ]);
      expect(await service.routeActivityScore('t1', input(70))).toBe('refreshed');
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith({
        where: { uid: 's-1' },
        data: expect.objectContaining({ score: 70 }),
      });
    });

    it('dismisses, as the system, an open scorecard candidate whose new score fell below the floor', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        { uid: 's-1', state: TeamClosureCandidateState.OPEN, source: 'ACTIVITY_SCORECARD', signals: {} },
      ]);
      expect(await service.routeActivityScore('t1', input(30))).toBe('stale_closed');
      expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith({
        where: { uid: 's-1' },
        data: expect.objectContaining({
          state: TeamClosureCandidateState.DISMISSED,
          reviewedByEmail: 'system',
          reviewNote: 'Activity score fell below review threshold (30)',
        }),
      });
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('suppresses a re-flag within the cooldown on the same evidence', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 's-1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'ACTIVITY_SCORECARD',
          reviewedByEmail: 'a@x.io',
          reviewedAt: daysAgo(30),
          reactivatedAt: null,
          signals: { strongUrls: [strong.url] },
        },
      ]);
      expect(await service.routeActivityScore('t1', input(70))).toBe('suppressed');
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
    });

    it('re-flags within the cooldown when a new strong URL appears', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 's-1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'ACTIVITY_SCORECARD',
          reviewedByEmail: 'a@x.io',
          reviewedAt: daysAgo(30),
          reactivatedAt: null,
          signals: { strongUrls: [] },
        },
      ]);
      expect(await service.routeActivityScore('t1', input(90))).toBe('opened');
    });

    it('re-flags after the cooldown', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 's-1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'ACTIVITY_SCORECARD',
          reviewedByEmail: 'a@x.io',
          reviewedAt: daysAgo(120),
          reactivatedAt: null,
          signals: { strongUrls: [strong.url] },
        },
      ]);
      expect(await service.routeActivityScore('t1', input(70))).toBe('opened');
    });

    it('applies the cooldown from the reactivation time', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 's-1',
          state: TeamClosureCandidateState.REACTIVATED,
          source: 'ACTIVITY_SCORECARD',
          reviewedByEmail: 'system',
          reviewedAt: daysAgo(200),
          reactivatedAt: daysAgo(10),
          signals: { strongUrls: [strong.url] },
        },
      ]);
      // the auto decision was the system's; the reactivation is the admin's and starts the cooldown
      expect(await service.routeActivityScore('t1', input(97))).toBe('suppressed');
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it('does not apply the cooldown after a system dismissal', async () => {
      const { service, tx } = setup();
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        {
          uid: 's-1',
          state: TeamClosureCandidateState.DISMISSED,
          source: 'ACTIVITY_SCORECARD',
          reviewedByEmail: 'system',
          reviewedAt: daysAgo(5),
          reactivatedAt: null,
          signals: { strongUrls: [strong.url] },
        },
      ]);
      expect(await service.routeActivityScore('t1', input(70))).toBe('opened');
    });

    it('tags a strong-evidence closure with its rule', async () => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      tx.team.findUnique.mockResolvedValue({ status: TeamStatus.ACTIVE, priority: 5, isFund: false });
      expect(await service.routeActivityScore('t1', input(96))).toBe('auto_confirmed');
      expect(tx.teamClosureCandidate.create.mock.calls[0][0].data.signals).toEqual({
        type: 'activity',
        strongUrls: [strong.url],
        websiteOutcome: 'OK',
        rule: 'strong_evidence',
      });
    });

    it.each([1, 2, 3])('never closes a priority %s team on a strong-evidence score', async (priority) => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      tx.team.findUnique.mockResolvedValue({ status: TeamStatus.ACTIVE, priority, isFund: false });
      expect(await service.routeActivityScore('t1', input(98))).toBe('opened');
      expect(tx.teamClosureCandidate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ score: 98, source: 'ACTIVITY_SCORECARD' }),
      });
      expect(tx.teamClosureCandidate.create.mock.calls[0][0].data.state).toBeUndefined();
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    it.each(['L0', 'Rejected'])('changes nothing for a team with access level %s', async (accessLevel) => {
      process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
      const { service, tx } = setup();
      tx.team.findUnique.mockResolvedValue({ status: TeamStatus.ACTIVE, accessLevel, priority: 5 });
      expect(await service.routeActivityScore('t1', input(98))).toBe('noop');
      expect(tx.teamClosureCandidate.findMany).not.toHaveBeenCalled();
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
      expect(tx.team.update).not.toHaveBeenCalled();
    });

    describe('dead-website rule (LAB-3741)', () => {
      const deadSite = (overrides: Record<string, unknown> = {}) => ({
        status: TeamStatus.ACTIVE,
        accessLevel: 'L1',
        priority: 5,
        isFund: false,
        activityScorecard: { consecutiveWebsiteFailures: 3 },
        ...overrides,
      });
      const dead = (score: number) => ({ ...input(score, [weak]), websiteOutcome: 'DNS_FAILURE' });
      let logSpy: jest.SpyInstance;
      let errorSpy: jest.SpyInstance;
      beforeEach(() => {
        process.env.TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED = 'true';
        logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
        errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      });
      afterEach(() => {
        logSpy.mockRestore();
        errorSpy.mockRestore();
      });

      it('closes a low-priority team with a dead website and no alive signal in a year, with its signals', async () => {
        const { service, prisma, tx, cacheService } = setup();
        tx.team.findUnique.mockResolvedValue(deadSite());

        expect(await service.routeActivityScore('t1', dead(85))).toBe('auto_confirmed');

        expect(mockAlive).toHaveBeenCalledWith(prisma, ['t1'], expect.any(Date), 365);
        expect(tx.teamClosureCandidate.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            teamUid: 't1',
            source: 'ACTIVITY_SCORECARD',
            score: 85,
            state: TeamClosureCandidateState.CONFIRMED,
            autoConfirmed: true,
            reviewedByEmail: 'system',
            signals: {
              type: 'activity',
              strongUrls: [],
              websiteOutcome: 'DNS_FAILURE',
              rule: 'dead_site',
              score: 85,
              consecutiveWebsiteFailures: 3,
              priority: 5,
              aliveWindowDays: 365,
            },
          }),
        });
        expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 't1' }, data: { status: TeamStatus.INACTIVE } });
        expect(cacheService.reset).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith(
          'Team auto-closed from activity score: team=t1 rule=dead_site score=85 failures=3 website=DNS_FAILURE priority=5'
        );
      });

      it('closes an existing open scorecard candidate', async () => {
        const { service, tx } = setup();
        tx.team.findUnique.mockResolvedValue(deadSite({ priority: 99 }));
        tx.teamClosureCandidate.findMany.mockResolvedValue([
          { uid: 's-1', state: TeamClosureCandidateState.OPEN, source: 'ACTIVITY_SCORECARD', signals: {} },
        ]);
        expect(await service.routeActivityScore('t1', dead(88))).toBe('auto_confirmed');
        expect(tx.teamClosureCandidate.update).toHaveBeenCalledWith({
          where: { uid: 's-1' },
          data: expect.objectContaining({ state: TeamClosureCandidateState.CONFIRMED, autoConfirmed: true }),
        });
      });

      it('keeps the team for review while the rule is off, without the alive lookup', async () => {
        delete process.env.TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED;
        process.env.TEAM_CLOSURE_AUTO_CONFIRM_ENABLED = 'true';
        const { service, tx } = setup();
        tx.team.findUnique.mockResolvedValue(deadSite());
        expect(await service.routeActivityScore('t1', dead(85))).toBe('opened');
        expect(mockAlive).not.toHaveBeenCalled();
        expect(tx.team.update).not.toHaveBeenCalled();
      });

      it.each<[string, Record<string, unknown>, number]>([
        ['one failed website check', { activityScorecard: { consecutiveWebsiteFailures: 1 } }, 85],
        ['a score below the minimum', {}, 79],
        ['priority 2', { priority: 2 }, 90],
        ['a fund', { isFund: true }, 90],
      ])('keeps %s for review', async (_label, team, score) => {
        const { service, tx } = setup();
        tx.team.findUnique.mockResolvedValue(deadSite(team));
        expect(await service.routeActivityScore('t1', dead(score))).toBe('opened');
        expect(tx.team.update).not.toHaveBeenCalled();
      });

      it('keeps a team with an alive signal in the last year for review', async () => {
        const { service, tx } = setup();
        tx.team.findUnique.mockResolvedValue(deadSite());
        mockAlive.mockResolvedValue(new Map([['t1', { kind: 'news', at: daysAgo(300) }]]));
        expect(await service.routeActivityScore('t1', dead(85))).toBe('opened');
        expect(tx.team.update).not.toHaveBeenCalled();
      });

      it('keeps a team an admin reactivated before for review', async () => {
        const { service, tx } = setup();
        tx.team.findUnique.mockResolvedValue(deadSite());
        tx.teamClosureCandidate.findMany.mockResolvedValue([
          {
            uid: 's-1',
            state: TeamClosureCandidateState.REACTIVATED,
            source: 'ACTIVITY_SCORECARD',
            reviewedByEmail: 'system',
            reviewedAt: daysAgo(400),
            reactivatedAt: daysAgo(200),
            signals: { strongUrls: [] },
          },
        ]);
        expect(await service.routeActivityScore('t1', dead(90))).toBe('opened');
        expect(tx.team.update).not.toHaveBeenCalled();
      });

      it('keeps the team for review and logs the error when the alive lookup fails', async () => {
        const { service, tx } = setup();
        tx.team.findUnique.mockResolvedValue(deadSite());
        mockAlive.mockRejectedValue(new Error('db down'));
        expect(await service.routeActivityScore('t1', dead(85))).toBe('opened');
        expect(tx.team.update).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('db down'));
      });
    });
  });

  it('reads the job flag', () => {
    expect(isTeamClosureReviewJobEnabled({ TEAM_CLOSURE_REVIEW_JOB_ENABLED: 'TRUE' })).toBe(true);
    expect(isTeamClosureReviewJobEnabled({})).toBe(false);
  });
});
