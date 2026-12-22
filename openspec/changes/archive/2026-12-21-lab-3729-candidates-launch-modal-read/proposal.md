## Why

The Candidates launch modal (LAB-3729, Goal LAB-3725) shows once to members in the launch audience. The frontend needs one small read that says whether to show it.

## What Changes

- `GET v1/candidate-pool/announcement` returns `{ show }`: true when the viewer is in the launch audience (`CandidatesLaunchAudienceService.includes`) and `Member.uiFlags.candidates_announcement` is not set.
- A launch switch: the route answers `{ show: false }` before any database read unless the setting `CANDIDATES_LAUNCH_MODAL_ENABLED` is `true` (trim, lower case; read on each request). It is turned on at launch, with the email run (LAB-3728). Nothing else reads it.
- The flag key is one exported constant, `CANDIDATES_ANNOUNCEMENT_UI_FLAG`; the frontend writes it through the existing ui-flags PATCH.
- Who can open the Candidates page does not change (CP-1).

## Capabilities

### Modified Capabilities

- `candidate-pool`: CP-8, the launch modal read.

## Impact

- Changed: `candidate-pool.controller.ts`, `candidate-pool.service.ts`, `libs/contracts/src/schema/candidate-pool.ts`. New: `candidate-pool/candidates-launch-modal.constants.ts`, the env setting `CANDIDATES_LAUNCH_MODAL_ENABLED` (`.env.example`). No schema or migration change.
