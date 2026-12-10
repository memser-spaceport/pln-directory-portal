export const TEAM_IMPACT_SORT = 'impact:desc';

// Each item adds `points` per unit, counting at most `cap` units: the score tops out at 87.
export const TEAM_IMPACT_WEIGHTS = {
  maintainedProjects: { points: 4, cap: 5 },
  helpedProjects: { points: 2, cap: 5 },
  recentEvents: { points: 2, cap: 10 },
  recentNews: { points: 3, cap: 4 },
  listedMembers: { points: 1, cap: 20 },
  openJobs: { points: 1, cap: 5 },
} as const;

export const TEAM_IMPACT_EVENT_WINDOW_DAYS = 365;

export const TEAM_IMPACT_NEWS_WINDOW_DAYS = 30;
