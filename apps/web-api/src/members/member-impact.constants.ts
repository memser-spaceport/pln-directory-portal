export const MEMBER_IMPACT_SORT = 'impact:desc';

// Each item adds `points` per unit, counting at most `cap` units: the score tops out at 51.
export const MEMBER_IMPACT_WEIGHTS = {
  officeHoursHeld: { points: 2, cap: 10 },
  projects: { points: 3, cap: 5 },
  recentEvents: { points: 1, cap: 10 },
  teamLead: { points: 4, cap: 1 },
  officeHoursOpen: { points: 2, cap: 1 },
} as const;

export const MEMBER_IMPACT_EVENT_WINDOW_DAYS = 365;
