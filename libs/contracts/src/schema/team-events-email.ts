/**
 * The "Add events you're going to" rule F3 (LAB-3599): why it does not apply to a live team, the first failing check in
 * this order. `team-not-public` is a team whose profile a logged-out visitor can't open (access level `L0`).
 */
export const TEAM_EVENTS_RUN_TEAM_STATUSES = ['no-matching-events', 'team-not-public', 'lists-events'] as const;
export type TeamEventsRunTeamStatus = typeof TEAM_EVENTS_RUN_TEAM_STATUSES[number];
