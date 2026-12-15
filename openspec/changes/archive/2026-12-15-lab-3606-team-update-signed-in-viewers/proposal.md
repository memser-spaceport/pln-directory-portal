## Why

Vova and Oleg decided that "Update your team" (LAB-3606) goes only to leads of a team that at least 2 signed-in members viewed. The email without viewers is dropped.

## What Changes

- A team needs `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` (2) or more different signed-in viewers in F1's window (`TEAM_VIEWERS_WINDOW_DAYS`, 60 days). Visitors who were not signed in do not count toward it. F1's minimum (`meetsF1Minimum`) no longer applies here.
- A team below it gets no email for any lead and the new team status `too-few-viewers`, checked after `hidden-team` and before the leads.
- Every email has the views block and F1's subject. The "{K} ways to keep {Team} up to date" subject, its intro and the "Add to {Team}’s profile" card title are gone. A team with no row still gets the email.
- The `nothing-to-show` team and lead statuses are gone. The route reports `signedInViewerCount`.
- The sent event no longer has `viewsBlock` (always true).

## Capabilities

### Modified Capabilities

- `activation-emails`: who gets "Update your team", its content and the run report.

## Impact

- `team-update-email` runner, email builder and their specs; `libs/contracts/src/schema/team-update-email.ts`. F1 and M1 do not change. No schema or env change.
