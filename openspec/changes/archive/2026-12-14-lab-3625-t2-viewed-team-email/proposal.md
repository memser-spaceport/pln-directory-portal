## Why

LAB-3625 (parent LAB-3624): T2 "Viewed a team". A signed-in member who opened the same team's page on 2 or more days last month and never asked for an intro gets one email that offers an intro. It is a fallback of the activation set: it runs on Thursday, after F1 or "Update your team" (Mon), J3 (Tue) and M1 (Wed), so the shared 7-day gap skips a member who already got one of those that week.

## Decisions beyond the ticket

- Only members who can send an intro request get T2: a current role on a PL Portfolio team (the intro sender rule). The team page shows "Request an intro" only to them, so for anyone else the email's button leads to a page without it. Status `cannot-request-intro`.
- "Not PL Infra": PL Infra is a member policy in the code, and no team is called "PL Infra", so the rule applies to the viewer: a member with the PL Infra policy gets no T2 (status `pl-infra`). Open question for the ticket owner.
- The 30-day window is the 30 UTC dates before the run's date; "no view in the last 7 days" is the run's date and the 6 UTC dates before it, as the shared gap.
- One T2 per viewer and run. When the top team fails a check (already sent, intro requested, still viewing), the next team that passes is used.
- No copy to `LABOS_EMAIL` (the ticket does not ask for one).
- Figma could not be read (MCP call limit). The copy is the ticket's; the card follows the T2 member card of LAB-3600 from the same file, with a rounded square for the logo.

## What Changes

- New module `apps/web-api/src/viewed-team-email/`: the view query, the template, the run, the weekly cron and a service route for QA.
- `ActivationEmailService`: the kind `viewed-team` and its once-per-team rule (`teamUid` on the send row). No new column, no migration.
- `apps/web-api/src/intro-requests/intro-requester-where.ts`: the intro sender rule as a leaf file, used by `IntroRequestsService` and T2.
- `libs/contracts/src/schema/viewed-team-email.ts`: a leaf zod schema for the service route.

## Capabilities

### Modified Capabilities

- `activation-emails`: new requirements "T2 Viewed a team" (who gets it, the email, schedule and run); the gap requirement names T2's once-per-team rule and its day.

## Impact

- No schema change.
- New optional env vars: `ACTIVATION_T2_ENABLED` (off unless exactly `true`), `ACTIVATION_T2_CRON`, `ACTIVATION_T2_MEMBER_UIDS`. `ACTIVATION_EMAIL_DRY_RUN` stays on; nothing is sent in this Goal.
- Known limit (LAB-3624): MCP lookups also write `TeamPageViewDay` until LAB-3601 ships.
