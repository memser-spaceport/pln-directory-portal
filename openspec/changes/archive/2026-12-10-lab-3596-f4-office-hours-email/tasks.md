## 1. Shared rules

- [x] 1.1 Kind `office-hours`, `F4_REPEAT_DAYS` and its repeat window in `ActivationEmailService`
- [x] 1.2 Move the F1 team-lead condition to `team-lead-where.ts`; export `MemberViewersService`

## 2. office-hours-email module

- [x] 2.1 Contract `libs/contracts/src/schema/office-hours-email.ts`
- [x] 2.2 Template from Figma 13460:2675 (subject, preview text, checklist, one button)
- [x] 2.3 Runner: audience, per-member status, send through `ActivationEmailService.send`, render-only mode
- [x] 2.4 Cron (`ACTIVATION_F4_ENABLED`, `ACTIVATION_F4_CRON`) and service route; module wired in `AppModule`

- [x] 2.5 `no-office-hours-access` status: `oh.supply.write` or directory admin
- [x] 2.6 Unknown keys in the service route's body are a 400

## 3. Tests and docs

- [x] 3.1 Specs for the audience, the repeat window, the gap, the template, the route and the cron; mutation check of the main conditions
- [x] 3.2 `AGENTS.md`: the module and its env vars
- [x] 3.3 Type check, touched specs, Prettier; archive this change into `openspec/specs/activation-emails`
