## Why

[LAB-3812](https://linear.app/protocollabs/issue/LAB-3812/job-board-add-a-dedicated-permission-to-view-candidates): Candidates page access should come from a dedicated permission, not from the back-office **Can view Candidates** checkbox.

## What Changes

- Add `candidates.view` and grant it to `directory_admin_pl_internal` and the seven founder policies.
- Open the Candidates page, list, reach-out, pool CV, and candidate agent when the member has `candidates.view` and meets the same member rules as a lead.
- Keep the PL Portfolio team-lead mark and the Directory Admin bypass.
- Keep the launch email and modal on the team-lead audience. A founder-policy holder does not get them unless they also lead a selected team.
- Remove `Member.canViewCandidates` and the back-office checkbox.

## Capabilities

### Modified Capabilities

- `candidate-pool`: who can open the pool, pool CVs, and the launch audience.
- `activation-emails`: which teams decide the launch email reason line.

## Impact

- `apps/web-api/prisma` schema, seed, and migrations.
- `apps/web-api/src/candidate-pool`, `apps/web-api/src/admin`, `apps/web-api/src/access-control-v2`.
- `apps/back-office` member modal.
