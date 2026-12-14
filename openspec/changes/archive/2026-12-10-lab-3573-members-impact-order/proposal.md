## Why

LAB-3573: the Members page lists members by "Impact" by default, so the people most active in the network come first. A–Z and Z–A stay available. Search keeps its relevance order.

## What Changes

- `MemberFilterQueryParams.sort` accepts `impact:desc` (contract). Without `sort` the list keeps the name order, so other callers do not change.
- `GET /v1/members-search?sort=impact:desc` without a search term: the matching uids come from the shared `memberSearchWhere`, one parameterized SQL query orders and pages them (`memberImpactOrder`), and the page is loaded with the list's usual select in that order (`memberImpactPage`). The set, `total` and `hasMore` are the same as the name order.
- Weights and caps live in `member-impact.constants.ts`. No schema change, no new index.

## Capabilities

### Modified Capabilities

- `member-search`: adds the impact order requirement.

## Impact

- `apps/web-api/src/members/`: `members.service.ts`, `member-search-filters.ts`, new `member-impact.constants.ts`, `member-impact-order.ts`, `member-impact-page.ts`, `member-impact-order.spec.ts`, `members-search-impact.spec.ts`.
- `libs/contracts/src/schema/member.ts`.
