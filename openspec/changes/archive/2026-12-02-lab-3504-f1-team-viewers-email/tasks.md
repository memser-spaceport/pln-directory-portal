## 1. Shared rules (moves, no behaviour change)

- [x] 1.1 Extract the "Show all Investors" `where` from `MembersService.searchMembers` into `members/member-investor-where.ts` (`investorMemberWhere()`); `searchMembers` uses it; a spec pins the object.
- [x] 1.2 Extract the team upcoming-events guest `where` from `ProfileEventsService.teamUpcoming` into `teamUpcomingGuestWhere(memberUids, now)` in `pl-events/profile-events.ts`; existing profile-events specs pass.

## 2. activation-emails

- [x] 2.1 `ActivationEmailInput.notSeenSince: Date | null`; null skips the came-back check.
- [x] 2.2 Optional `trackProperties`; track `activation-email-sent` after a real send only (`ANALYTICS_EVENTS.ACTIVATION_EMAILS.SENT`).
- [x] 2.3 Specs for both.

## 3. Contract

- [x] 3.1 `libs/contracts/src/schema/team-viewers.ts`: roles, missing fields, `TeamViewersResponseSchema`, the service-route request and response schemas (zod leaf module).

## 4. team-viewers module

- [x] 4.1 `TeamViewersService`: viewers SQL (D1), visible filter, investors, role mix and label (D2, D3), missing fields (D4), team summary.
- [x] 4.2 `GET v1/teams/:uid/viewers` controller with the flag, team and lead/admin checks (D5).
- [x] 4.3 `team-viewers-email.ts`: subject, preheader, HTML rows and text (D8).
- [x] 4.4 `TeamViewersEmailRunner` (D6), `TeamViewersEmailJob` cron (D7), service controller (D7).
- [x] 4.5 `TeamViewersModule` wired in `AppModule`.
- [x] 4.6 Specs as in design "Tests"; PGlite check of the shipped SQL in the scratchpad; mutation check of each new test.

## 5. Docs and checks

- [x] 5.1 AGENTS.md: the new module and env vars.
- [x] 5.2 Run the touched specs and `tsc` on `apps/web-api/tsconfig.build.json`; report pre-existing failures apart.
- [x] 5.3 Archive this change into `openspec/specs/` (`team-viewers` new, `activation-emails` updated).
