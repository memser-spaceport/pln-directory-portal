## 1. Contract

- [x] 1.1 `sort` accepts `impact:desc`

## 2. Order

- [x] 2.1 Weights and caps in `member-impact.constants.ts`
- [x] 2.2 `memberImpactOrder()`: portfolio main team, score, last activity, name, uid, paged in SQL with parameters only
- [x] 2.3 `memberImpactPage()` and the `searchMembers` branch for `sort=impact:desc` without a search term

## 3. Tests

- [x] 3.1 Each weight and cap, group first, tie-breaks, paging, parameterized uids
- [x] 3.2 Same set, `total` and `hasMore` as the name order; name order without `sort`; search ignores impact; contract accepts `impact:desc`

## 4. Docs

- [x] 4.1 Spec `member-search`
