## Why

LAB-3504 is the first founder activation email of LAB-3399: F1 "Who viewed your team". Team leads of a team that 3 or more members viewed in the last 30 days get an email with the count, the role mix of the viewers and the empty fields of the team profile. A link opens a page that names the viewers. LAB-3507 records the views (`TeamPageViewDay`); LAB-3506 built the shared send rules (`ActivationEmailService.send`). This change reads the views, picks the recipients, renders and sends F1, and serves the viewers page API.

Decisions (Dec 2, 2026, shared FE/BE brief):

- A viewer is a member with a `TeamPageViewDay` row for the team in the last 30 UTC days, minus the team's own members, PL Infra and deleted or `Rejected` members. Bots cannot sign in, so no bot rule.
- Two questions are open with Vova and ship as switches: F1 to every qualifying lead or only to inactive leads (`ACTIVATION_F1_INACTIVE_DAYS`, unset = every lead), and naming the viewers (`TEAM_VIEWERS_PAGE_ENABLED`, off by default: the route answers 404 and the email has no "See who viewed" link).
- F1 runs from a weekly cron only when `ACTIVATION_F1_ENABLED=true`, with an optional team allowlist, on top of the LAB-3506 dry-run default.

## What Changes

- New module `apps/web-api/src/team-viewers/`:
  - the viewers query (one SQL statement, exclusions in SQL), the role mix and the missing fields of a team;
  - `GET v1/teams/:uid/viewers` for the team's leads and directory admins;
  - the F1 email (render from the Figma F1 frames) and the F1 run: pick teams with 3+ viewers, pick their leads, send through `ActivationEmailService.send`;
  - a weekly cron and a service route that runs F1 for given teams and can return the rendered email without sending (QA).
- `ActivationEmailService.send`: `notSeenSince` may be null (no came-back check), and every real send tracks `activation-email-sent` in PostHog with the caller's properties.
- Two small extractions so F1 uses the same rules as the directory: the "Show all Investors" member filter (`members/`) and the team upcoming-events guest filter (`pl-events/profile-events.ts`). Both are moves, not behaviour changes.
- The shared activation footer follows the Figma footer changed after LAB-3506: "Manage preferences" and "Unsubscribe" instead of "Stop these emails" (same stop token, same List-Unsubscribe headers).
- `libs/contracts`: a leaf zod schema for the viewers response and the service route.

## Capabilities

### New Capabilities

- `team-viewers`: who counts as a viewer of a team, the viewers page API, and the F1 email with its run, cron and flags.

### Modified Capabilities

- `activation-emails`: the came-back check is optional per call, a sent activation email is tracked, and the footer has "Manage preferences" and "Unsubscribe".

## Impact

- No schema change and no migration. The viewers query reads `TeamPageViewDay`, `Member`, `Team`, `TeamMemberRole`, `PolicyAssignment` and `Policy` with existing indexes.
- New env vars, all optional: `ACTIVATION_F1_ENABLED`, `ACTIVATION_F1_CRON`, `ACTIVATION_F1_TEAM_UIDS`, `ACTIVATION_F1_INACTIVE_DAYS`, `TEAM_VIEWERS_PAGE_ENABLED`. A real send still needs `ACTIVATION_EMAIL_DRY_RUN=false`, `IS_EMAIL_ENABLED=true` and `ACTIVATION_EMAIL_TOKEN_SECRET`.
- Frontend (portal-v2, separate PR): `/teams/{uid}/viewers` behind `NEXT_PUBLIC_SHOW_TEAM_VIEWERS`, and `?edit=profile` on the team page.
