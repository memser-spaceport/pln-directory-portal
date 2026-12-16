## Why

LAB-3640 (Goal LAB-3561) changes the rows of "Update your team". The Office Hours row is gone. Events and a new Post news row are in every email, so the F3 match is no longer needed. The deal row keeps the F2 rule as it is; whether it drops "maintains a project" is open with Anuj.

## What Changes

- Rows, in order: `focus-areas` (no focus area), `deal` (F2), `events` (always), `post-news` (always). No `office-hours` row; every lead of a team gets the same rows.
- Events row: "Add your team’s events" / "Add an event your team hosts, speaks at or joins.", to the team page `#events`, no event named.
- Post news row: "Post news" / "Want to share something? Post it on the news feed. It can be part of the next LabOS digest that goes to all subscribers.", to the team page with `?post=news` and the email's UTM. Icon: the digest's megaphone `email-icon-megaphone@2x.png`, a stand-in. The events and post news copy is a placeholder pending Polina; the forum is the other post news target under review.
- Every email has the rows card. A lead's team is picked by the rows that apply (focus areas, deal), then viewers, then name.
- F2's product check is one constant, `ADD_DEAL_REQUIRES_PRODUCT`.
- The F3 (`team-events-email`) and F4 (`office-hours-email`) modules, their contracts and requirements are removed: nothing else used them.
- The spec states that "the last 2 weeks" is F1's fixed `TEAM_VIEWERS_WINDOW_PHRASE` and the email does not name the 60-day window. No code change there.

## Capabilities

### Modified Capabilities

- `activation-emails`: the rows of "Update your team"; F3 and F4 removed.

## Impact

- `team-update-email` (email, runner, module, specs), `libs/contracts/src/schema/team-update-email.ts` (`TEAM_UPDATE_ROWS`: `office-hours` out, `post-news` in), `add-deal-email` (one constant). Deleted: `team-events-email/`, `office-hours-email/`, `libs/contracts/src/schema/{team-events-email,office-hours-email}.ts`. No schema or env change. The megaphone PNG is already on production; no frontend release needed.
