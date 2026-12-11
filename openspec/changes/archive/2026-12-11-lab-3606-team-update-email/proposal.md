## Why

LAB-3606 (parent LAB-3561): team leads get one activation email about their team instead of F1, F2, F3 and F4 as four separate ones. It shows who viewed the team and lists the things this lead can do now, only those that apply.

Decisions (Dec 10 and 11, 2026, LAB-3561):

- A new kind, `team-update`. F1 stays as it is and keeps running until this email ships; then F1 is switched off with `ACTIVATION_F1_ENABLED=false`.
- The rules are the existing ones: F1's leads, viewer minimum and viewers; the F2 (deal), F3 (events) and F4 (Office Hours) rules, read-only since LAB-3605; no focus area, as in F1's missing fields.
- One email per lead per run, about the team with the most to show. The same lead gets it at most once in 14 UTC dates, whatever the team (review of #3916: per team, a lead of two teams got it every Monday and never got M1 or J3).
- No email about an `L0` team, and none to a lead who is not approved (review of #3916).

Open questions for Anuj and Polina, built with the ticket's defaults, each one constant or string:

- 14 or 30 days per lead: `TEAM_UPDATE_REPEAT_DAYS`.
- Whether a team with few viewers gets it for its to-do rows alone: yes, as the ticket says.
- The subject without the views block, "{K} ways to keep {Team} up to date", and the row texts: `COPY` in `team-update-email.ts`.
- The layout of the rows: F4's step card, with the row title as the link.

## What Changes

- New module `apps/web-api/src/team-update-email/`: the template, the run, the weekly cron and a service route for QA.
- `ActivationEmailService`: the kind `team-update`, its 14-date repeat window per lead, and the copy to `LABOS_EMAIL`. No change to the shared rules.
- `libs/contracts/src/schema/team-update-email.ts`: a leaf zod schema for the service route.
- `TeamViewersModule` exports `TeamViewersService`. No behaviour change for F1.

## Capabilities

### Modified Capabilities

- `activation-emails`: new requirements for who gets the "update your team" email, what it shows, and its schedule and on-demand run.

## Impact

- No schema change and no migration.
- New optional env vars: `ACTIVATION_TEAM_UPDATE_ENABLED` (off unless `true`), `ACTIVATION_TEAM_UPDATE_CRON`, `ACTIVATION_TEAM_UPDATE_TEAM_UIDS`. `ACTIVATION_EMAIL_DRY_RUN` stays on; nothing is sent in this Goal.
- While F1 and this email are both on they run in the same slot, and the 7-day gap lets a lead get only one of them.
