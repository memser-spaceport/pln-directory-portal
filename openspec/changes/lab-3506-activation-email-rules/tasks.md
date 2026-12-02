## 1. Schema

- [ ] 1.1 Add `Member.lastSeenAt`, `Member.profileUpdatedAt`, `Team.profileUpdatedAt`, `NotificationSetting.activationEmailsEnabled`, model `ActivationEmailSend`; one migration

## 2. Activity signals

- [ ] 2.1 `LastSeenInterceptor` (global), throttled, non-blocking; skip /mcp and service routes
- [ ] 2.2 `ProfileActivityService` and the member/team edit handlers that call it

## 3. Send rules and send

- [ ] 3.1 Stop token util (`ACTIVATION_EMAIL_TOKEN_SECRET`, 365 days)
- [ ] 3.2 Activation footer in `emailShell`; `sendHtmlEmail` headers
- [ ] 3.3 `ActivationEmailService.send` with skip reasons, claim/release, modes

## 4. Routes

- [ ] 4.1 Public `POST v1/activation-emails/stop` and `/resume` (token in body or query), contracts, analytics events
- [ ] 4.2 Signed-in `GET/PUT v1/notification/settings/:memberUid/activation-emails`

## 5. Tests

- [ ] 5.1 Rules: each skip reason, the 90-day cap across kinds, release on SES failure, concurrent claims
- [ ] 5.2 Token, routes, interceptor throttle, handler stamps (self vs other member)
