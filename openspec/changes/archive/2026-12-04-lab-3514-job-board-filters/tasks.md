## 1. Contract

- [x] 1.1 Query params `teamType`, `payMin`, `payCurrency`, `payPeriod` and the all-or-none `superRefine`.
- [x] 1.2 `team.teamType` on the list group only; `teamType`, `payCurrency`, `payPeriod` facets; `400` on both routes.

## 2. Service and controller

- [x] 2.1 `buildWhere` team type and pay predicates with `dropTeamType` and `dropPay`.
- [x] 2.2 `getFilters` facets; `listJobOpenings` team type.
- [x] 2.3 `this.parse` on `getJobs` and `getJobFilters`.

## 3. Checks

- [x] 3.1 Query service specs (filters, no-match cases, combined filters, facets) and controller spec (400 on both routes).
- [x] 3.2 Archive this change into `openspec/specs/job-board-filters`.
