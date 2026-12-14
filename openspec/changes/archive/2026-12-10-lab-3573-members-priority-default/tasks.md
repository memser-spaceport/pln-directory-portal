## 1. Contract

- [x] 1.1 Members `sort`: `name:asc | name:desc | priority:asc`
- [x] 1.2 Teams `sort`: back to `name:asc | name:desc`

## 2. Order

- [x] 2.1 `memberPriorityOrder()`: current main team priority (none last), name, uid, paged in SQL with parameters only
- [x] 2.2 `memberPriorityPage()` and the `searchMembers` branch for `sort=priority:asc` without a search term

## 3. Impact order withdrawn

- [x] 3.1 Remove `member-impact-*`, `team-impact-*`, their specs and the shared attended-events SQL
- [x] 3.2 Teams search back to one `findMany` + `count`; stats news window renamed `TEAM_STATS_NEWS_WINDOW_DAYS`

## 4. Tests

- [x] 4.1 Order keys, nulls and no main team last, past roles ignored, ties, paging, parameterized uids
- [x] 4.2 Same set, `total` and `hasMore` as the name order; name order without `sort`; search keeps relevance; contracts
- [x] 4.3 Teams: priority order without `sort`, name orders, contract rejects `impact:desc`

## 5. Docs

- [x] 5.1 Specs `member-search`, `team-search`
