## Why

LAB-3573: the Teams page lists teams by "Impact" by default, so PL Portfolio teams and the teams most active in the network come first. It replaces the old "Default" order, which sorted by `priority`, a value only admins can see. A–Z and Z–A stay available.

## What Changes

- `TeamFilterQueryParams.sort` accepts `impact:desc` (contract). Without `sort` the list keeps the priority order, so other callers (homepage, MCP tools) do not change.
- `GET /v1/teams-search?sort=impact:desc`: the matching uids come from the same `where` as today, one parameterized SQL query orders and pages them (`teamImpactOrder`), and the page is loaded with the list's usual select (`TEAM_SEARCH_SELECT`) in that order (`teamImpactPage`). The set, `total`, `followingTotal` and `hasMore` are the same as the priority order. A search term does not change the order.
- The guest-row SQL that counts attended events (event rows plus location-only rows) moves to `pl-events/attended-events-sql.ts`, used by both the member and the team impact order.
- Weights and caps live in `team-impact.constants.ts`. No schema change, no new index.

## Capabilities

### New Capabilities

- `team-search`: the impact order of `GET /v1/teams-search` (the module had no spec before this change).

## Impact

- `apps/web-api/src/teams/`: `teams.service.ts`, new `team-impact.constants.ts`, `team-impact-order.ts`, `team-impact-page.ts`, `team-search-select.ts`, `team-impact-order.spec.ts`, `teams-search-impact.spec.ts`.
- `apps/web-api/src/pl-events/attended-events-sql.ts` (new), `apps/web-api/src/members/member-impact-order.ts` (uses it).
- `libs/contracts/src/schema/team.ts`.
