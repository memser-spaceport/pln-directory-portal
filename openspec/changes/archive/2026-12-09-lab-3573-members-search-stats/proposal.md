## Why

LAB-3573: the Members page shows a stats strip for the chosen collection, for example "5 members · 5 teams · 17 office hours held · 9 projects". The counts must cover exactly the members the list shows for the same filters.

## What Changes

- New `GET /v1/members-search/stats` (ts-rest `searchMembersStats`, query `MemberFilterQueryParams`) returning `{ members, teams, officeHoursHeld, projects }`.
- The where-building moves out of `MembersService.searchMembers` into `memberSearchWhere()` (`member-search-where.ts`), used by the list and the stats. The list's behaviour does not change.
- The counts run in the database: `member.count`, `member.aggregate` (`_sum.scheduleMeetingCount`), and `team.count` / `project.count` with relation filters on the same where. No member rows are loaded.
- No schema change.

## Capabilities

### Modified Capabilities

- `member-search`: adds the stats requirement.

## Impact

- `apps/web-api/src/members/`: `members.service.ts`, `members.controller.ts`, new `member-search-where.ts`, `member-search-stats.ts`, `member-search-filters.ts`, `members-search-stats.spec.ts`.
- `libs/contracts/src/lib/contract-member.ts`.
