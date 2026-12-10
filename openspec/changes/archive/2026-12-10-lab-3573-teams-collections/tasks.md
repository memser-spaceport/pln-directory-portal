## 1. Contract

- [x] 1.1 `TeamFilterQueryParams.isRecent`
- [x] 1.2 `searchTeamsStats` at `GET /v1/teams-search/stats`

## 2. Search

- [x] 2.1 `recentTeamWhere()` shared by `GET /v1/teams` and `GET /v1/teams-search`
- [x] 2.2 `teamSearchWhere()` used by the list and the stats; same where as before for every existing filter
- [x] 2.3 `isRecent` narrows the other filters; `total`, `hasMore` and `followingTotal` follow

## 3. Stats

- [x] 3.1 `teamSearchStats()`: teams, members with a current role, projects maintained or helped with, news in the last 30 days
- [x] 3.2 Controller endpoint with the list's guard, viewer resolution and cache

## 4. Tests

- [x] 4.1 `isRecent`: window, env, values, combined with filters, followingTotal
- [x] 4.2 Stats: each figure, same where as the list (status, L0, followingOnly), past roles, deleted projects, news window, zeros, contract
- [x] 4.3 Where pinned to what `searchTeams` built before the move

## 5. Docs

- [x] 5.1 Spec `team-search`
