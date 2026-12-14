## Why

The Founders and Researchers groups matched any role string, including ended roles and titles such as Marketing Research. Protocol Labs staff then led those groups because their team priority is 1. The groups now use current roles, and current Protocol Labs staff have their own group.

## What Changes

- `GET /v1/members-search` and `/stats` accept `collection=founders|researchers|investors|plStaff`.
- Founders and researchers match current team roles only. Researchers also match a current team tagged DeSci, Frontier Tech, or BCI.
- Those three groups leave out current Protocol Labs staff. PL Staff is that staff.
- The `roles` filter is unchanged. The default sort is unchanged.

## Capabilities

### Modified Capabilities

- `member-search`: `collection` selects one of the four member groups.

## Impact

- `apps/web-api/src/members/member-collection-where.ts` and `member-search-where.ts`.
- `libs/contracts/src/schema/member.ts`.
- `openspec/specs/member-search/spec.md`.
