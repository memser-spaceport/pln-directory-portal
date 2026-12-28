## Why

Title-based Candidates access was removed. Team leads still need the page. Founders and recruiters should get access only when a Directory Admin grants it.

## What Changes

- Add `Member.canViewCandidates`, default false.
- Open the Candidates page, list, reach-out, pool CV, and candidate agent when that flag is set and the member meets the same member rules as a lead.
- Keep the launch email and modal lead-only.
- Let only a Directory Admin set the flag on the admin member PATCH.
- Add one checkbox on the back-office member modal.

## Capabilities

### Modified Capabilities

- `candidate-pool`: who can open the pool.

## Impact

- `apps/web-api/prisma/schema.prisma` and a migration.
- `apps/web-api/src/candidate-pool`, `apps/web-api/src/admin`.
- `apps/back-office` member modal.
