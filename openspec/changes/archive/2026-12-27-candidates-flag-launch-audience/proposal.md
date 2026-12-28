## Why

Recruiters who get the Candidates flag can open the page. Before the title-access hotfix they also got the launch email and the modal. The flag should restore that announcement.

## What Changes

- Put members with `canViewCandidates` in the launch email and modal audience, with the same member rules as a lead.
- Keep a founder or recruiting title out of that audience.
- Show a flagged member's current selected-team roles in the launch list, so the email can use those teams' open roles.

## Capabilities

### Modified Capabilities

- `candidate-pool`: launch email and modal audience.
- `activation-emails`: which teams decide the launch email reason line.

## Impact

- `apps/web-api/src/candidate-pool/candidates-launch-audience.ts`
- `apps/web-api/src/candidate-pool/candidates-launch-audience.service.ts`
- `apps/web-api/src/candidates-launch-email`
