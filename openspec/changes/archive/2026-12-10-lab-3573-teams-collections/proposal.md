## Why

LAB-3573: the Teams page gets quick filters ("Founder-led startups", "Investment funds", "Research labs", "Joined this month") and, for a chosen filter, a header with the set's numbers: teams, members, projects and posts this month. "Joined this month" needs a recent-teams filter on the search the list uses, and the header needs counts for exactly the teams the list shows.

## What Changes

- `TeamFilterQueryParams` accepts `isRecent` (contract). `GET /v1/teams-search?isRecent=true` keeps teams created in the last `RECENT_RECORD_DURATION_IN_DAYS` days (30 by default), the window `GET /v1/teams` already uses, now shared as `recentTeamWhere()`.
- New `GET /v1/teams-search/stats` (contract `searchTeamsStats`): same params, guard, status-filter resolution and cache as the list; returns `{ teams, members, projects, postsThisMonth }`, counted in the database.
- The list's where-building moves out of `searchTeams` into `teamSearchWhere()`, used by both endpoints; tier and priority parsing move to `teamTierWhere()` / `teamPriorityWhere()` (the service's `buildTierFilter` / `buildPriorityFilter` call them). The investment-focus lookup now sends values as parameters. The `focusAreas` debug log is gone.
- The controller resolves the viewer (`followingOnly`, followed teams, status filter) once for both endpoints.
- No schema change, no new index.

## Capabilities

### Modified Capabilities

- `team-search`: `isRecent` and the stats endpoint.

## Impact

- `apps/web-api/src/teams/`: `teams.service.ts`, `teams.controller.ts`, new `team-recent-where.ts`, `team-search-filters.ts`, `team-search-where.ts`, `team-search-stats.ts`, `team-tier-where.ts`, `team-priority-where.ts`, `teams-search-recent.spec.ts`, `teams-search-stats.spec.ts`.
- `libs/contracts/src/schema/team.ts`, `libs/contracts/src/lib/contract-team.ts`.
