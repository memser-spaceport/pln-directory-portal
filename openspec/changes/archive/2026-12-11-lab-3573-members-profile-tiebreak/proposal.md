## Why

The Members Default order used name A–Z after main-team priority, so a page of one priority still looked alphabetical. The second key is now how much of the profile is filled.

## What Changes

- `sort=priority:asc` still orders by current main-team priority (none last). The next key is the profile completeness score, higher first, then `uid`. Name is not a sort key.
- A search term still uses relevance, then name.

## Capabilities

### Modified Capabilities

- `member-search`: the priority-order tie-break changes from name to profile fill.

## Impact

- `apps/web-api/src/members/member-priority-order.ts` and its spec.
- `openspec/specs/member-search/spec.md`.
