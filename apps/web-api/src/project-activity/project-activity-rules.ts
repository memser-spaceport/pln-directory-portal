import { ProjectActivityProposal, ProjectStatus } from '@prisma/client';
import { DAY_IN_MS } from '../constants/time';

/** Work this recent proposes ACTIVE, whatever else is known. */
export const RECENT_DAYS = 90;
/** Silence longer than this proposes INACTIVE without a second signal. */
export const LONG_SILENCE_DAYS = 365;
/** How long a decision against a proposal keeps that proposal out of review. */
export const DECISION_SILENCE_DAYS = 365;

export type ActivityReasonCode =
  | 'RECENT_COMMIT'
  | 'RECENTLY_CREATED'
  | 'LONG_SILENCE'
  | 'QUIET'
  | 'ALL_ARCHIVED'
  | 'BOT_COMMITS_ONLY'
  | 'GITHUB_NOT_FOUND'
  | 'NO_GITHUB_LINK'
  | 'TEAM_INACTIVE'
  | 'WEBSITE_DEAD'
  | 'WEBSITE_FAILED_ONCE'
  | 'WEBSITE_OK'
  | 'WEBSITE_UNCLEAR'
  | 'WEBSITE_NOT_CHECKED'
  | 'NO_WEBSITE';

export type ActivityReason = { code: ActivityReasonCode; detail: string };

export type GithubSignal = {
  outcome: 'FOUND' | 'BOT_ONLY' | 'NOT_FOUND' | 'NO_LINK';
  lastActivityAt: Date | null;
  allArchived: boolean;
  /** Links GitHub answered with 404. */
  missing: string[];
};

export type WebsiteSignal = {
  state: 'OK' | 'DEAD' | 'FAILED_ONCE' | 'UNCLEAR' | 'NOT_CHECKED' | 'NONE';
  detail: string;
};

export type ProjectSignals = {
  github: GithubSignal;
  website: WebsiteSignal;
  teamInactive: boolean;
  teamName: string | null;
  createdAt: Date;
};

const day = (date: Date) => date.toISOString().slice(0, 10);
const olderThan = (date: Date, days: number, now: Date) => now.getTime() - date.getTime() > days * DAY_IN_MS;

const WEBSITE_REASONS: Record<WebsiteSignal['state'], ActivityReasonCode> = {
  OK: 'WEBSITE_OK',
  DEAD: 'WEBSITE_DEAD',
  FAILED_ONCE: 'WEBSITE_FAILED_ONCE',
  UNCLEAR: 'WEBSITE_UNCLEAR',
  NOT_CHECKED: 'WEBSITE_NOT_CHECKED',
  NONE: 'NO_WEBSITE',
};

/**
 * Proposes a status from the evidence. The reasons list every signal seen, not only the deciding one, so an admin also
 * sees evidence that points the other way.
 */
export function assessProject(
  signals: ProjectSignals,
  now: Date
): { proposal: ProjectActivityProposal; reasons: ActivityReason[] } {
  const { github, website, teamInactive, teamName, createdAt } = signals;
  const { lastActivityAt } = github;
  const recentCommit = !!lastActivityAt && !olderThan(lastActivityAt, RECENT_DAYS, now);
  const longSilence = !!lastActivityAt && olderThan(lastActivityAt, LONG_SILENCE_DAYS, now);
  const recentlyCreated = !olderThan(createdAt, RECENT_DAYS, now);
  const websiteDead = website.state === 'DEAD';

  const reasons: ActivityReason[] = [];
  if (lastActivityAt) {
    const code = recentCommit ? 'RECENT_COMMIT' : longSilence ? 'LONG_SILENCE' : 'QUIET';
    reasons.push({ code, detail: `Last commit by a person: ${day(lastActivityAt)}` });
  }
  if (github.allArchived) reasons.push({ code: 'ALL_ARCHIVED', detail: 'Every linked repository is archived' });
  if (github.outcome === 'BOT_ONLY') {
    reasons.push({ code: 'BOT_COMMITS_ONLY', detail: 'Only bot commits in the recent history' });
  }
  if (github.missing.length > 0) {
    reasons.push({ code: 'GITHUB_NOT_FOUND', detail: `Not found on GitHub: ${github.missing.join(', ')}` });
  }
  if (github.outcome === 'NO_LINK') reasons.push({ code: 'NO_GITHUB_LINK', detail: 'No GitHub link' });
  if (recentlyCreated) reasons.push({ code: 'RECENTLY_CREATED', detail: `Created ${day(createdAt)}` });
  if (teamInactive) {
    reasons.push({ code: 'TEAM_INACTIVE', detail: `Maintainer team ${teamName ?? ''} is inactive`.replace('  ', ' ') });
  }
  reasons.push({ code: WEBSITE_REASONS[website.state], detail: website.detail });

  const propose = (): ProjectActivityProposal => {
    if (recentCommit || recentlyCreated) return ProjectActivityProposal.ACTIVE;
    if (longSilence || github.allArchived) return ProjectActivityProposal.INACTIVE;
    const inactive = lastActivityAt ? teamInactive || websiteDead : teamInactive && websiteDead;
    return inactive ? ProjectActivityProposal.INACTIVE : ProjectActivityProposal.UNCLASSIFIED;
  };
  return { proposal: propose(), reasons };
}

/** Whether an admin should look at the project: its proposal differs from its status and was not decided against lately. */
export function needsReview(
  project: {
    status: ProjectStatus;
    proposal: ProjectActivityProposal;
    decidedOnProposal: ProjectActivityProposal | null;
    decidedAt: Date | null;
  },
  now: Date
): boolean {
  const { status, proposal, decidedOnProposal, decidedAt } = project;
  if (proposal === ProjectActivityProposal.UNCLASSIFIED || proposal === status) return false;
  const decided = decidedOnProposal === proposal && !!decidedAt && !olderThan(decidedAt, DECISION_SILENCE_DAYS, now);
  return !decided;
}
