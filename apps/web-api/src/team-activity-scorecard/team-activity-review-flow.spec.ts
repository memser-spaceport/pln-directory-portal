/** Scoring and routing together (LAB-3642): the real AI service, run and closure review; only I/O is stubbed. */
jest.mock('ai', () => ({ generateText: jest.fn() }));
// The provider service pulls an ESM-only dependency the jest runtime cannot parse.
jest.mock('../shared/ai-provider.service', () => ({ AiProviderService: class {} }));
jest.mock('../shared/anthropic-web-search', () => ({
  ANTHROPIC_WEB_SEARCH_COST_USD: 0.01,
  askClaudeWithWebSearch: jest.fn(),
}));
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));
jest.mock('./alive-signals', () => ({
  ...jest.requireActual('./alive-signals'),
  findAliveSignals: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('./website-probe', () => ({ ...jest.requireActual('./website-probe'), probeWebsite: jest.fn() }));

import { TeamStatus } from '@prisma/client';
import { askClaudeWithWebSearch } from '../shared/anthropic-web-search';
import { TeamClosureReviewService } from '../team-closure-review/team-closure-review.service';
import { TeamActivityAiService } from './team-activity-ai.service';
import { TeamActivityScorecardService } from './team-activity-scorecard.service';
import { probeWebsite } from './website-probe';

const mockClaude = askClaudeWithWebSearch as jest.Mock;

const row = {
  uid: 't1',
  name: 'Mosaia',
  website: 'https://mosaia.example',
  linkedinHandler: null,
  twitterHandler: null,
  shortDescription: null,
  activityScorecard: null,
};

function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    team: {
      findMany: jest.fn().mockResolvedValue([row]),
      findUnique: jest.fn().mockResolvedValue({ status: TeamStatus.ACTIVE }),
      update: jest.fn().mockResolvedValue({}),
    },
    teamActivityScorecard: { createMany: jest.fn(), updateMany: jest.fn() },
    teamClosureCandidate: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
    teamActivityScorecard: { update: jest.fn().mockResolvedValue({}), updateMany: jest.fn() },
  };
  const provider = { getProvider: () => 'anthropic', getModelName: () => 'claude-sonnet-4-6' };
  const ai = new TeamActivityAiService(provider as any, { isConfigured: () => false } as any);
  const review = new TeamClosureReviewService(prisma as any, { reset: jest.fn() } as any);
  return { service: new TeamActivityScorecardService(prisma as any, ai, review), tx, prisma };
}

const claudeSays = (body: Record<string, unknown>, urls: string[] = [], completedSearches = 2) =>
  mockClaude.mockResolvedValue({
    text: JSON.stringify(body),
    urls,
    completedSearches,
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  });

const announcement = {
  probabilityInactive: 97,
  summary: 'Shut down.',
  evidence: [{ kind: 'OFFICIAL_ANNOUNCEMENT', strength: 'STRONG', url: 'https://news.example/bye' }],
};

describe('scorecard run to closure review, with auto-confirm on', () => {
  const env = process.env;
  beforeEach(() => {
    process.env = { ...env, TEAM_CLOSURE_AUTO_CONFIRM_ENABLED: 'true' };
    delete process.env.TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD;
    delete process.env.TEAM_ACTIVITY_REVIEW_THRESHOLD;
    delete process.env.TEAM_ACTIVITY_AI_MAX_PER_RUN;
    (probeWebsite as jest.Mock).mockResolvedValue({
      outcome: 'CONNECTION_ERROR',
      httpStatus: null,
      finalUrl: null,
      matchedPhrase: null,
    });
  });
  afterAll(() => {
    process.env = env;
  });

  it('sends a team with an unreachable website and no announcement to admin review, still ACTIVE', async () => {
    const { service, tx } = setup();
    claudeSays({
      probabilityInactive: 72,
      summary: 'No recent activity.',
      evidence: [{ kind: 'WEBSITE_DOWN', strength: 'WEAK', url: null }],
    });

    expect(await service.run()).toMatchObject({ aiScored: 1, routed: { opened: 1 } });

    const { data } = tx.teamClosureCandidate.create.mock.calls[0][0];
    expect(data).toMatchObject({ teamUid: 't1', source: 'ACTIVITY_SCORECARD', score: 72 });
    expect(data).not.toHaveProperty('state', 'CONFIRMED');
    expect(data.evidence.evidence[0]).toMatchObject({ kind: 'WEBSITE_DOWN', strength: 'WEAK' });
    expect(tx.team.update).not.toHaveBeenCalled();
  });

  it('does not close a team on an announcement URL the search did not return', async () => {
    const { service, tx } = setup();
    claudeSays(announcement, ['https://other.example/page']);
    expect(await service.run()).toMatchObject({ routed: { opened: 1 } });
    expect(tx.team.update).not.toHaveBeenCalled();
  });

  it('closes a team on an announcement the search returned', async () => {
    const { service, tx } = setup();
    claudeSays(announcement, ['https://news.example/bye']);
    expect(await service.run()).toMatchObject({ routed: { auto_confirmed: 1 } });
    expect(tx.team.update).toHaveBeenCalledWith({ where: { uid: 't1' }, data: { status: TeamStatus.INACTIVE } });
  });

  it('keeps the team not scored and opens nothing when no search ran', async () => {
    const { service, tx, prisma } = setup();
    claudeSays(announcement, [], 0);
    expect(await service.run()).toMatchObject({ aiFailed: 1, aiScored: 0, routed: {} });
    expect(prisma.teamActivityScorecard.update.mock.calls[0][0].data).not.toHaveProperty('score');
    expect(tx.teamClosureCandidate.create).not.toHaveBeenCalled();
  });
});
