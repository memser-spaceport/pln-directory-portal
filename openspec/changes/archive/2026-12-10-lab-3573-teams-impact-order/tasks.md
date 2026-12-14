## 1. Contract

- [x] 1.1 `sort` accepts `impact:desc`

## 2. Order

- [x] 2.1 Weights, caps and windows in `team-impact.constants.ts`
- [x] 2.2 `attendedEventsSql()` shared by the member and team impact orders
- [x] 2.3 `teamImpactOrder()`: portfolio, score, name, uid, each item aggregated once and LEFT JOINed, paged in SQL with parameters only
- [x] 2.4 `teamImpactPage()` and the `searchTeams` branch for `sort=impact:desc`

## 3. Tests

- [x] 3.1 Each weight and cap, helps-with excludes maintained, group first, tie-breaks, windows, paging, parameterized uids
- [x] 3.2 Same set, `total`, `followingTotal` and `hasMore` as the priority order; priority order without `sort`; contract accepts `impact:desc`

## 4. Docs

- [x] 4.1 Spec `team-search`
