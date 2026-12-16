## 1. Send rules

- [x] 1.1 Kind `team-events` and `F3_REPEAT_DAYS` (30 UTC dates, per member and team) in `ActivationEmailService`

## 2. Selection

- [x] 2.1 City and focus area matching on the formats found on dev (`team-events-email.logic.ts`)
- [x] 2.2 Reads: events of the next 30 days, active teams, teams that already list an upcoming event
- [x] 2.3 Run: one email per lead, repeat window per member and team, run report and log with team and events
- [x] 2.4 Pick leads with F1's own rule (`TeamViewersEmailRunner.leads`)

## 3. Email

- [x] 3.1 Template from Figma 13465:3598, desktop and mobile, with no member counts
- [x] 3.2 Cron (Friday 09:00 UTC) and `POST v1/service/activation-emails/team-events/run`

## 4. Tests and docs

- [x] 4.1 Specs for the matching, the run, the template, the send rule, the cron and the route; mutation check of the key conditions
- [x] 4.2 `AGENTS.md`, `.env.example` and the `activation-emails` spec
