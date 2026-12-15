## 1. T3 Office Hours only

- [x] 1.1 Add `no-office-hours` and `cannot-book` to the T3 status order and to `VIEWED_MEMBER_RUN_STATUSES`
- [x] 1.2 Look up `oh.demand.read` once per viewer and run; a failed lookup is `cannot-book` (logged)
- [x] 1.3 Remove the profile version from `t3Email` and `view-profile` from the response `action`
- [x] 1.4 `renderOnly`: no email for pairs without bookable Office Hours
- [x] 1.5 Tests: template, runner (statuses, fallthrough to the next viewed member, one lookup per viewer, failed lookup)
- [x] 1.6 Update the `activation-emails` spec and AGENTS.md
