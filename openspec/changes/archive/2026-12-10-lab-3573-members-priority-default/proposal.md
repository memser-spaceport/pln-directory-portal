## Why

LAB-3573 stakeholder feedback (2026-12-10): the Members and Teams pages drop the "Impact" order. Members gets a Default order by the priority of each member's team, as Teams already has; Teams goes back to its Default (priority), A–Z and Z–A. Activity points are not needed now.

## What Changes

- `MemberFilterQueryParams.sort` accepts `name:asc`, `name:desc` and `priority:asc` (contract). Without `sort` the list keeps the name order, so other callers do not change.
- `GET /v1/members-search?sort=priority:asc` without a search term: the matching uids come from the shared `memberSearchWhere`, one parameterized SQL query orders and pages them by current main team priority (none last), name and uid (`memberPriorityOrder`), and the page is loaded with the list's usual select in that order (`memberPriorityPage`). The set, `total` and `hasMore` are the same as the name order. A search term keeps the relevance order.
- Impact order withdrawn on both endpoints: `impact:desc` leaves both contracts (`TeamFilterQueryParams.sort` is `name:asc | name:desc` again), and `member-impact-*`, `team-impact-*` and the attended-events SQL they shared are removed. The teams stats keep their news window, renamed `TEAM_STATS_NEWS_WINDOW_DAYS`; `DAY_IN_MS` and `TEAM_SEARCH_SELECT` stay.
- No schema change, no new index.

## Capabilities

### Modified Capabilities

- `member-search`: the impact order requirement is replaced by the main team priority order.
- `team-search`: the impact order requirement is replaced by the priority/name order the endpoint had before LAB-3573.

## Impact

- `apps/web-api/src/members/`: `members.service.ts`, `member-search-filters.ts`, `member-search.constants.ts`, new `member-priority-order.ts`, `member-priority-page.ts`, `member-priority-order.spec.ts`, `members-search-priority.spec.ts`; `member-impact-*` and `members-search-impact.spec.ts` removed.
- `apps/web-api/src/teams/`: `teams.service.ts`, `team-search-filters.ts`, `team-search-stats.ts`, new `team-search-stats.constants.ts`, `teams-search-sort.spec.ts`; `team-impact-*` and `teams-search-impact.spec.ts` removed.
- `apps/web-api/src/pl-events/attended-events-sql.ts` removed (no other caller).
- `libs/contracts/src/schema/member.ts`, `libs/contracts/src/schema/team.ts`.
