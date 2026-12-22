## Why

The Candidates launch email (LAB-3728) did not say why the reader gets it and did not link the open roles. The copy also has to match the new sub-title of the Candidates page (LAB-3738, Goal LAB-3725).

## What Changes

- After the greeting, one sentence says why: the reader's team has open roles (the team name links to its page), their teams have open roles (links the Job Board), or they lead a team in the PL Portfolio (links the Job Board). Only teams with the lead mark count.
- An open role is what the Candidates page counts, except board-group roles: they are not on the host team's page, which the email links. The page's rule moved to one shared function; the page returns the same openings.
- New words for the paragraph. The subject, preheader, picture, button and its link stay.
- The run response has `variant` per recipient and the `variants` totals, so an admin can check the dry run. The open roles are read once per run, before the first email.
- Who gets the email, the send path, the once-ever rule and the modal read do not change.

## Capabilities

### Modified Capabilities

- `activation-emails`: the text of the Candidates launch email and which open roles count.
- `candidate-pool`: the run response (CP-7).

## Impact

- New: `candidate-pool/open-roles-where.ts`. Changed: `candidates-launch-email/`, `CandidatesLaunchAudienceService.teamsWithOpenRoles`, `CandidatePoolService` (uses the shared rule), `libs/contracts/src/schema/candidates-launch-email.ts`. No schema or env change.
- The words of the "no open roles" sentence need Polina's approval before the real run.
