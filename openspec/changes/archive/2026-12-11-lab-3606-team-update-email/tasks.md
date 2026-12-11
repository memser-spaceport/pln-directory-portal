## 1. Shared send

- [x] 1.1 Kind `team-update`, `TEAM_UPDATE_REPEAT_DAYS` and its repeat window, and the copy to `LABOS_EMAIL`
- [x] 1.2 Export `TeamViewersService` from `TeamViewersModule`

## 2. team-update-email module

- [x] 2.1 Contract `libs/contracts/src/schema/team-update-email.ts`
- [x] 2.2 Template: F1's header and viewers card, the rows as F4's step card, the buttons
- [x] 2.3 Runner: the rows per team and per lead, the team per lead, the send, render-only mode
- [x] 2.4 Cron (`ACTIVATION_TEAM_UPDATE_ENABLED`, `ACTIVATION_TEAM_UPDATE_CRON`) and service route; module wired in `AppModule`

## 3. Tests and docs

- [x] 3.1 Specs for every acceptance criterion, the template, the route and the cron; mutation check of the main conditions
- [x] 3.2 `AGENTS.md`: the module and its env vars; `.env.example`
- [x] 3.3 Type check, touched specs, Prettier; archive this change into `openspec/specs/activation-emails`
