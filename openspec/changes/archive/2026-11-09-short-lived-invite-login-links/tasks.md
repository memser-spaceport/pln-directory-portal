## 1. Token lifetime

- [x] 1.1 Add `LOGIN_TOKEN_TTL_SECONDS` (72 hours) to `auth/auth.constants.ts` and use it as the `issueLoginToken` default
- [x] 1.2 Drop the 10-day constants from `spv-spotlight-mailer.ts`, `team-pitch-participants.service.ts` and `export-spotlight-investor-login-links.ts`
