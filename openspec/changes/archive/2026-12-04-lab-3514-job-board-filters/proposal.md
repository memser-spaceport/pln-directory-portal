## Why

LAB-3514 (Goal LAB-3331): the job board will offer team type and pay filters (UI in LAB-3413). The API must filter the list by team type and pay, return the facets for them, and tell each group's team type. Bad query input gave `500` (for example `?windowDays=abc`).

Decisions (Dec 4, 2026, Nick in #labos-team; contract confirmed by Anna):

- A team is `portfolio` when it has the "PL Portfolio" community affiliation. Every other team is `network`.
- The pay filter needs `payMin`, `payCurrency` and `payPeriod` together. A role matches when `payMax >= payMin` in the same currency and period. No conversion.
- `windowDays` keeps the date `postedDate ?? detectionDate`.

## What Changes

- `libs/contracts/src/schema/job-opening.ts`: `teamType`, `payMin`, `payCurrency`, `payPeriod` in `JobsListQueryParams`, with a `superRefine` for the all-or-none rule. `JobsListTeamGroupSchema` adds `team.teamType` to the list response only. `JobsFiltersResponseSchema` adds `teamType`, `payCurrency`, `payPeriod`.
- `libs/contracts/src/lib/contract-job-openings.ts`: a declared `400` on `getJobs` and `getJobFilters`.
- `JobOpeningsController`: `getJobs` and `getJobFilters` parse with `this.parse`, which throws `BadRequestException`.
- `JobOpeningsQueryService`: `buildWhere` adds the team type and pay predicates with `dropTeamType` and `dropPay`; `getFilters` counts the new facets; `listJobOpenings` sets `team.teamType`.

## Capabilities

### New Capabilities

- `job-board-filters`: team type and pay filters, their facets, and the 400 for bad query input.

## Impact

- No schema change, no migration, no new env var, no data change.
- Frontend: additive. The list group team and the facets get new fields. `GET /for-you` does not change.
