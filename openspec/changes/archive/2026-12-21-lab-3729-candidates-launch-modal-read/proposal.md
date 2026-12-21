## Why

The Candidates launch modal (LAB-3729, Goal LAB-3725) shows once to members in the launch audience. The frontend needs one small read that says whether to show it.

## What Changes

- `GET v1/candidate-pool/announcement` returns `{ show }`: true when the viewer is in the launch audience (`CandidatesLaunchAudienceService.includes`) and `Member.uiFlags.candidates_announcement` is not set.
- The flag key is one exported constant, `CANDIDATES_ANNOUNCEMENT_UI_FLAG`; the frontend writes it through the existing ui-flags PATCH.
- Who can open the Candidates page does not change (CP-1).

## Capabilities

### Modified Capabilities

- `candidate-pool`: CP-8, the launch modal read.

## Impact

- Changed: `candidate-pool.controller.ts`, `candidate-pool.service.ts`, `libs/contracts/src/schema/candidate-pool.ts`. No schema, env or migration change.
