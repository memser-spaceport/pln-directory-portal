## Why

The design of the Candidates launch email changed on 2026-12-23 (LAB-3725): a shorter paragraph, the button higher up, and the reason the reader gets the email as a small line under it.

## What Changes

- New order: picture, greeting, one paragraph, button, a small grey line. The line replaces the sentence after the greeting and names no team: "your team", "one of your teams", or the PL Portfolio line when no team has an open role. "Job Board" is its link.
- New preheader. The subject and the picture stay.
- The button and the picture open the Candidates page filtered by the open roles of the reader's teams (the page's own `role` filter). No filter with no open role, or when the URL would pass 2,000 characters.
- The footer of this email has no "You received this email because..." line. Other emails keep it.
- `variant` `several-teams` now means more than one team, at least one with an open role. Before, it needed two teams with open roles.
- Who gets the email, the send path and the modal do not change.

## Capabilities

### Modified Capabilities

- `activation-emails`: the text, the line and the link of the Candidates launch email.
- `candidate-pool`: the meaning of `variant` in the run response (CP-7).

## Impact

- `candidates-launch-email/`, `CandidatesLaunchAudienceService.openRoleTitles` (was `teamsWithOpenRoles`), `emailShell` and `ActivationEmailInput` (`hideFooterReason`), a comment in `libs/contracts/src/schema/candidates-launch-email.ts`. No schema, env or dependency change.
