## Why

LAB-3573: the Members page gets a "Joined this month" quick filter. `isRecent` worked only on `GET /v1/members`; `GET /v1/members-search`, which the Members page calls, ignored it.

## What Changes

- `GET /v1/members-search` accepts `isRecent` (`true` as a query string or boolean) and narrows the results to members created in the last `RECENT_RECORD_DURATION_IN_DAYS` days (default 30). `total` counts the narrowed results.
- The window moves to `recentMemberWhere()` (`apps/web-api/src/members/member-recent-where.ts`), which `buildRecentMembersFilter` (`GET /v1/members`) now uses too, unchanged.
- `MemberFilterQueryParams` gets `isRecent`. No schema change.

## Capabilities

### New Capabilities

- `member-search`: the `isRecent` filter on `GET /v1/members-search`.

## Impact

- `apps/web-api/src/members/members.service.ts`, `member-recent-where.ts`, `members-search-recent.spec.ts`; `libs/contracts/src/schema/member.ts`.
