import { ProjectActivityProposal, ProjectStatus } from '@prisma/client';
import { DAY_IN_MS } from '../constants/time';
import { GithubSignal, ProjectSignals, WebsiteSignal, assessProject, needsReview } from './project-activity-rules';

const NOW = new Date('2026-12-22T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_IN_MS);

const NO_LINK: GithubSignal = { outcome: 'NO_LINK', lastActivityAt: null, allArchived: false, missing: [] };
const commit = (days: number, rest: Partial<GithubSignal> = {}): GithubSignal => ({
  ...NO_LINK,
  outcome: 'FOUND',
  lastActivityAt: ago(days),
  ...rest,
});
const site = (state: WebsiteSignal['state']): WebsiteSignal => ({ state, detail: state });

const assess = (signals: Partial<ProjectSignals>) =>
  assessProject(
    { github: NO_LINK, website: site('OK'), teamInactive: false, teamName: 'Acme', createdAt: ago(1000), ...signals },
    NOW
  );
const codes = (signals: Partial<ProjectSignals>) => assess(signals).reasons.map(({ code }) => code);

describe('assessProject', () => {
  it.each<[string, Partial<ProjectSignals>, ProjectActivityProposal]>([
    // Recent work
    ['a commit last week under an inactive team', { github: commit(7), teamInactive: true }, 'ACTIVE'],
    ['a commit exactly 90 days ago', { github: commit(90) }, 'ACTIVE'],
    ['a recent commit wins over a dead website', { github: commit(1), website: site('DEAD') }, 'ACTIVE'],
    ['a new project with no evidence', { createdAt: ago(90) }, 'ACTIVE'],
    ['a new project with an old repository', { createdAt: ago(10), github: commit(900) }, 'ACTIVE'],
    // Long silence
    ['a last commit 3 years ago under an active team', { github: commit(3 * 365) }, 'INACTIVE'],
    ['a last commit 366 days ago', { github: commit(366) }, 'INACTIVE'],
    ['a last commit exactly 365 days ago', { github: commit(365) }, 'UNCLASSIFIED'],
    ['all repositories archived', { github: commit(200, { allArchived: true }) }, 'INACTIVE'],
    // In between
    ['91 days of silence, no second signal', { github: commit(91) }, 'UNCLASSIFIED'],
    ['180 days of silence and an inactive team', { github: commit(180), teamInactive: true }, 'INACTIVE'],
    ['180 days of silence and a dead website', { github: commit(180), website: site('DEAD') }, 'INACTIVE'],
    ['180 days of silence and one failed check', { github: commit(180), website: site('FAILED_ONCE') }, 'UNCLASSIFIED'],
    // No GitHub evidence
    ['an inactive team and a working website', { teamInactive: true }, 'UNCLASSIFIED'],
    ['an active team and a dead website', { website: site('DEAD') }, 'UNCLASSIFIED'],
    ['an inactive team and a dead website', { teamInactive: true, website: site('DEAD') }, 'INACTIVE'],
    ['an inactive team and no website', { teamInactive: true, website: site('NONE') }, 'UNCLASSIFIED'],
    ['only bot commits', { github: { ...NO_LINK, outcome: 'BOT_ONLY' } }, 'UNCLASSIFIED'],
  ])('%s', (_name, signals, expected) => {
    expect(assess(signals).proposal).toBe(expected);
  });

  it('lists the evidence that points the other way too', () => {
    expect(codes({ github: commit(900), website: site('OK') })).toEqual(['LONG_SILENCE', 'WEBSITE_OK']);
    expect(codes({ github: commit(5), teamInactive: true })).toEqual(['RECENT_COMMIT', 'TEAM_INACTIVE', 'WEBSITE_OK']);
  });

  it('names a broken link and says when only bots commit', () => {
    const missing = assess({ github: { ...NO_LINK, outcome: 'NOT_FOUND', missing: ['acme/gone'] } });
    expect(missing.proposal).toBe('UNCLASSIFIED');
    expect(missing.reasons[0]).toEqual({ code: 'GITHUB_NOT_FOUND', detail: 'Not found on GitHub: acme/gone' });
    expect(codes({ github: { ...NO_LINK, outcome: 'BOT_ONLY' } })).toContain('BOT_COMMITS_ONLY');
  });
});

describe('needsReview', () => {
  const review = (
    status: ProjectStatus,
    proposal: ProjectActivityProposal,
    decidedOnProposal: ProjectActivityProposal | null = null,
    decidedAt: Date | null = null
  ) => needsReview({ status, proposal, decidedOnProposal, decidedAt }, NOW);

  it('is true when a proposal differs from the status', () => {
    expect(review('ACTIVE', 'INACTIVE')).toBe(true);
    expect(review('INACTIVE', 'ACTIVE')).toBe(true);
  });

  it('is false when they agree or the proposal is unclassified', () => {
    expect(review('ACTIVE', 'ACTIVE')).toBe(false);
    expect(review('INACTIVE', 'INACTIVE')).toBe(false);
    expect(review('INACTIVE', 'UNCLASSIFIED')).toBe(false);
  });

  it('stays quiet for 12 months after a decision on the same proposal', () => {
    expect(review('ACTIVE', 'INACTIVE', 'INACTIVE', ago(7))).toBe(false);
    expect(review('ACTIVE', 'INACTIVE', 'INACTIVE', ago(365))).toBe(false);
    expect(review('ACTIVE', 'INACTIVE', 'INACTIVE', ago(366))).toBe(true);
  });

  it('comes back when the proposal changes after the decision', () => {
    expect(review('INACTIVE', 'ACTIVE', 'INACTIVE', ago(30))).toBe(true);
    expect(review('ACTIVE', 'INACTIVE', 'UNCLASSIFIED', ago(30))).toBe(true);
  });
});
