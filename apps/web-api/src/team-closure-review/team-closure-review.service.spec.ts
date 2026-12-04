import { ConflictException, NotFoundException } from '@nestjs/common';
import { TeamClosureCandidateState, TeamStatus } from '@prisma/client';
import { TeamClosureReviewService, isTeamClosureReviewJobEnabled } from './team-closure-review.service';
import { closureKeywords, detectClosureSignals } from './team-closure-signals';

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
    },
    team: { update: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
    teamClosureCandidate: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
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

      expect(result).toEqual({ scanned: 2, matched: 1, created: 1, refreshed: 0, skippedReviewed: 0 });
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
        { uid: 'open-1', teamUid: 't1', state: TeamClosureCandidateState.OPEN, evidenceHash: hashOf() },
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
        { uid: 'open-1', teamUid: 't1', state: TeamClosureCandidateState.OPEN, evidenceHash: hashOf() },
      ]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 0, refreshed: 0 });
      expect(tx.teamClosureCandidate.update).not.toHaveBeenCalled();
    });

    it('does not flag a dismissed team again on the same evidence', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        { uid: 'd-1', teamUid: 't1', state: TeamClosureCandidateState.DISMISSED, evidenceHash: hashOf() },
      ]);

      const result = await service.runReview();

      expect(result).toMatchObject({ created: 0, skippedReviewed: 1 });
      expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
    });

    it('flags a dismissed team again when its evidence changes', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1', { dealStatus: 'Dissolved' })]);
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        { uid: 'd-1', teamUid: 't1', state: TeamClosureCandidateState.DISMISSED, evidenceHash: hashOf() },
      ]);

      const result = await service.runReview();

      expect(result.created).toBe(1);
    });

    it('compares against the latest reviewed candidate only', async () => {
      const { service, tx } = setup();
      tx.affinityCompany.findMany.mockResolvedValue([company('t1')]);
      // ordered detectedAt desc: the newest review was on different evidence
      tx.teamClosureCandidate.findMany.mockResolvedValue([
        { uid: 'd-2', teamUid: 't1', state: TeamClosureCandidateState.DISMISSED, evidenceHash: 'other' },
        { uid: 'd-1', teamUid: 't1', state: TeamClosureCandidateState.DISMISSED, evidenceHash: hashOf() },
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

  it('reads the job flag', () => {
    expect(isTeamClosureReviewJobEnabled({ TEAM_CLOSURE_REVIEW_JOB_ENABLED: 'TRUE' })).toBe(true);
    expect(isTeamClosureReviewJobEnabled({})).toBe(false);
  });
});
