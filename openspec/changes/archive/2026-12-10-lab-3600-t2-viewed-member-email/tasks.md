## 1. Shared send path

- [x] 1.1 Migration: nullable `ActivationEmailSend.aboutMemberUid`
- [x] 1.2 Kind `viewed-member`, `aboutMemberUid` on the input and the send row, and the once-ever rule in `ActivationEmailService`

## 2. viewed-member-email module

- [x] 2.1 Contract `libs/contracts/src/schema/viewed-member-email.ts`
- [x] 2.2 View query: the same-day team page, the window, later views, Office Hours requests, shared teams, earlier T2
- [x] 2.3 Template from Figma 13362:2139 (Office Hours version) and the version without Office Hours
- [x] 2.4 Runner: statuses, one per viewer, `oh.demand.read`, send through `ActivationEmailService.send`, render-only mode
- [x] 2.5 Cron (`ACTIVATION_T2_ENABLED`, `ACTIVATION_T2_CRON`) and service route; module wired in `AppModule`

## 3. Tests and docs

- [x] 3.1 Specs for the audience, the once-ever rule, the gap, the template, the route and the cron; the shipped SQL checked on PGlite; mutation check of the main conditions
- [x] 3.2 `AGENTS.md`: the module and its env vars; `.env.example`
- [x] 3.3 Type check, touched specs, Prettier; archive this change into `openspec/specs/activation-emails`
