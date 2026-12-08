## Why

LAB-3566 (parent LAB-3399): activation emails should be at least seven days apart for each recipient, across all kinds. Until now J3 and M1 were blocked by any activation email in the last 90 days, while F1 only checked "same lead, same team, F1 in the last 14 days" and ignored other kinds. So M1 on Wednesday and then F1 the next Monday both went out, five days apart.

Decisions (Dec 8, 2026, by the person who owns the ticket):

- One gap between any two activation emails, every kind including F1: none sent on today's UTC date or the 6 UTC dates before it. UTC dates, not `sentAt > now - 7 x 24 h`: last week's 09:00 send is recorded a few seconds or minutes after 09:00, so a rolling window would block next week's 09:00 run and every weekly email would slip to every other week.
- Each email keeps or gets its own repeat window on top of the gap: F1 14 days per lead and team (unchanged), M1 30 UTC dates per member (equal to the M1 viewers window, so each M1 covers new views), J3 30 UTC dates per member. Without these, M1 and J3 would repeat weekly to a member who does not come back.
- The 90-day cross-kind cap is removed. The profile-update pause, the opt-out and the came-back check do not change (R3).
- The skip reason stays `cap`.
- Open question from the ticket: when several emails are due for one member, their order is TBD. For now the cron days decide it (F1 Monday, J3 Tuesday, M1 Wednesday, 09:00 UTC).

## What Changes

- `ActivationEmailService` cap check (`capped`, also re-run inside `claim` under the per-member lock): any send in the 7-UTC-date gap, or a send inside the email's own repeat window.
- Constants: `ACTIVATION_EMAIL_CAP_DAYS` (90) removed; `ACTIVATION_EMAIL_GAP_DAYS` (7), `M1_REPEAT_DAYS` (30), `J3_REPEAT_DAYS` (30) and `utcDateWindowStart` added.
- The F1 runner keeps its own 14-day team pre-filter. F1 now also skips (`cap`) a lead who got J3 or M1 in the gap.
- No schema change, no API change. `reason` in the run reports stays a string with the same values.

## Capabilities

### Modified Capabilities

- `activation-emails`: the cap requirement is replaced by the gap and the repeat windows.
- `member-viewers`: MV-4 names the new send rules.
- `team-viewers`: TV-5: F1 waits for the gap.

## Impact

- `apps/web-api/src/activation-emails/activation-email.service.ts`, `activation-emails.constants.ts` and the service spec.
- Doc comments in the F1, J3 and M1 jobs and runners; `AGENTS.md`.
