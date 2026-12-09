## 1. Shared where

- [x] 1.1 Move the `searchMembers` where-building to `memberSearchWhere()`, unchanged

## 2. Stats

- [x] 2.1 `memberSearchStats()`: member count, `scheduleMeetingCount` sum, visible main teams, projects not deleted
- [x] 2.2 `GET /v1/members-search/stats` in the contract and the controller, with the list's guard, interceptor and no-cache

## 3. Tests

- [x] 3.1 Same where for list and stats, `members` equals `total`, hand-computed counts, main teams only, deleted projects skipped, zeros for an empty set, raw-SQL topic and investment-focus lookups

## 4. Docs

- [x] 4.1 Spec `member-search`
