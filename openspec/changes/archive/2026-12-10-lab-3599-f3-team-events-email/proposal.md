## Why

LAB-3599 (parent LAB-3561) is the first email of the second activation batch: F3 "Add events you're going to". Few teams list events on their profile, so a lead whose team lists none gets one email when a network event is about to start in the team's city or in its focus areas. LAB-3506 and LAB-3566 built the shared send rules; F1 (LAB-3504) and M1 (LAB-3547) are the model for the run, the cron, the service route and the template.

Decisions (Dec 10, 2026, by the ticket owner and Anuj):

- Audience: the team leads F1 uses, of a team with a matching event that starts in the next 30 days and no upcoming event on its profile. No attendance threshold, and the email shows no member counts.
- F3 skips `L0` teams, whose profile signed-out visitors can't open. F1's lead rule stays as it is.
- Kind `team-events`, repeated per member and team after 30 UTC dates, on top of the shared 7-day gap. Not copied to `LABOS_EMAIL`.
- Friday 09:00 UTC, after F1 (Monday), J3 (Tuesday) and M1 (Wednesday).

What the dev data looks like (read through the public dev API on Dec 10), and the matching rule it led to:

- `Team.locations` is free text typed by the team ("San Francisco, United States", "New York", "Odessa", "USA") and mostly empty: 8 of 1,081 teams have one.
- A gathering (`PLEventLocation.location`) is a city with or without a country ("Lisbon, Portugal", "Bangkok", "zürich") but also a country ("USA", "India"), a region ("South India") or "Others". `country` is mostly empty. For a country gathering, the city is only in `PLEvent.venueAddress` ("415 Mission St, San Francisco, CA 94105, USA").
- `PLEvent.tags` hold the events portal's codes `FA1` to `FA4` (3 of 676 events), whose names are four of the directory's top-level focus areas, and free text that is sometimes a focus area title ("AI", "Privacy", "DePIN"; about 90 uses).

So cities are compared as normalized names with a small alias map, taken from the gathering and from the venue address. A country or a US state is never a city, and two labels that name different countries do not match. Tags are compared with the titles of the team's focus areas and of their top-level areas, after a code is turned into its name.

## What Changes

- New module `apps/web-api/src/team-events-email/`: the matching (pure), the reads, the template, the run, a weekly cron and a service route that can return the rendered email without sending (QA).
- `libs/contracts/src/schema/team-events-email.ts`: a leaf zod schema for the service route.
- `activation-emails`: the kind `team-events` and `F3_REPEAT_DAYS` (30). No change to the common send rules.
- F3 picks leads with the F1 runner's own `leads` method, now public, so there is one lead rule. No behaviour change for F1.

## Capabilities

### Modified Capabilities

- `activation-emails`: new requirements for who gets F3, the F3 email, and its schedule and on-demand run.

## Impact

- No schema change and no migration.
- New env vars, all optional: `ACTIVATION_F3_ENABLED` (off unless `true`), `ACTIVATION_F3_CRON` (default Friday 09:00 UTC) and `ACTIVATION_F3_TEAM_UIDS` (only these teams). A real send still needs `ACTIVATION_EMAIL_DRY_RUN=false`, `IS_EMAIL_ENABLED=true` and `ACTIVATION_EMAIL_TOKEN_SECRET`, and waits until events on team profiles is announced.
- Frontend: none. The links go to existing pages: `/events/all`, `/events/all?event=<uid>` (opens the event drawer, where a member says they are going) and `/events/submit?team=<uid>`.
