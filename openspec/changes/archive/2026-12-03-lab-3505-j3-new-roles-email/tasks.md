## 1. Contract

- [x] 1.1 `libs/contracts/src/schema/new-roles-email.ts`: the service-route request and response schemas (zod leaf module).

## 2. new-roles-email module

- [x] 2.1 `new-roles-email.logic.ts`: new-since date, matching with the For You text match, exclusions, topics and board categories.
- [x] 2.2 `new-roles-email.ts`: subject, preheader, HTML rows and text, links with `utm_campaign=j3`.
- [x] 2.3 `NewRolesEmailRunner`: selection (batched), per-member status, send through `ActivationEmailService.send`, render-only mode with a real stop token.
- [x] 2.4 `NewRolesEmailJob` cron (`ACTIVATION_J3_ENABLED`, `ACTIVATION_J3_CRON`) and `NewRolesServiceController`.
- [x] 2.5 `NewRolesEmailModule` wired in `AppModule`.
- [x] 2.6 Specs for matching, template, run, route and cron; mutation check of the main rules.

## 3. Docs and checks

- [x] 3.1 AGENTS.md: the new module and env vars.
- [x] 3.2 Run the touched specs and `tsc` on `apps/web-api/tsconfig.build.json`.
- [x] 3.3 Archive this change into `openspec/specs/activation-emails`.
