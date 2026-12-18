## 1. Bring T3 back

- [x] 1.1 Restore the `viewed-member-email` module and its contract from LAB-3600 (with its review fixes)
- [x] 1.2 Rename T2 to T3: constants, flag, cron, member list, UTM, comments
- [x] 1.3 Default cron Friday 09:00 UTC
- [x] 1.4 The `viewed-member` kind and its once-per-viewed-member rule in `ActivationEmailService`; `AppModule` and `.env.example`

## 2. Check and document

- [x] 2.1 Tests: eligibility SQL, copy, one link, flag and cron (default and `ACTIVATION_T3_CRON`), the send rule; mutation check
- [x] 2.2 Type check, activation email tests, AGENTS.md and this spec
