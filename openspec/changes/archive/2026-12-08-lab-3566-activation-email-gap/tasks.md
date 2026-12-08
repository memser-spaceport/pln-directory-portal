## 1. Send rule

- [x] 1.1 Replace the 90-day cap in `ActivationEmailService.capped` with the 7-UTC-date gap across kinds and the per-email repeat window (F1 14 days per team, J3 and M1 30 UTC dates)
- [x] 1.2 Constants `ACTIVATION_EMAIL_GAP_DAYS`, `J3_REPEAT_DAYS`, `M1_REPEAT_DAYS`, helper `utcDateWindowStart`; remove `ACTIVATION_EMAIL_CAP_DAYS`

## 2. Tests

- [x] 2.1 AC1 both orders, AC2 next weekly run at 09:00, AC3 opt-out, 7 days minus 1 minute, 6 days 23 hours over a UTC midnight, M1 and J3 repeat at 8 days, no 90-day cap
- [x] 2.2 Mutation check of the date comparison and the repeat windows

## 3. Docs

- [x] 3.1 Job and runner comments, `AGENTS.md`, specs `activation-emails`, `member-viewers`, `team-viewers`
