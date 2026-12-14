## 1. Shared send

- [x] 1.1 Kind `viewed-team` and its once-per-team repeat rule
- [x] 1.2 The intro sender rule in `intro-requester-where.ts`, used by `IntroRequestsService`

## 2. viewed-team-email module

- [x] 2.1 Contract `libs/contracts/src/schema/viewed-team-email.ts`
- [x] 2.2 View query (raw SQL), template, runner with render-only mode
- [x] 2.3 Cron (`ACTIVATION_T2_ENABLED`, `ACTIVATION_T2_CRON`, `ACTIVATION_T2_MEMBER_UIDS`) and service route; module wired in `AppModule`

## 3. Tests and docs

- [x] 3.1 Specs for every acceptance criterion, the template, the route and the cron; SQL checked on PGlite with mutants
- [x] 3.2 `AGENTS.md`: the module and its env vars; `.env.example`
- [x] 3.3 Type check, touched specs, Prettier; archive this change into `openspec/specs/activation-emails`
