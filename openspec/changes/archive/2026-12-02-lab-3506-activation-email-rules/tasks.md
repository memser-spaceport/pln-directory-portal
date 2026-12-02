## 1. Schema

- [x] 1.1 Add models `MemberActivity` (`lastSeenAt`, `profileUpdatedAt`) and `TeamActivity` (`profileUpdatedAt`), `NotificationSetting.activationEmailsEnabled`, model `ActivationEmailSend`; one migration

## 2. Activity signals

- [x] 2.1 `LastSeenInterceptor` (global), throttled, non-blocking; skip /mcp and service routes
- [x] 2.2 `ProfileActivityService` and the member/team edit handlers that call it

## 3. Send rules and send

- [x] 3.1 Stop token util (`ACTIVATION_EMAIL_TOKEN_SECRET`, 365 days)
- [x] 3.2 Activation footer in `emailShell`; `sendHtmlEmail` headers
- [x] 3.3 `ActivationEmailService.send` with skip reasons, claim/release, modes

## 4. Routes

- [x] 4.1 Public `POST v1/activation-emails/stop` and `/resume` (token in body or query), contracts, analytics events
- [x] 4.2 Signed-in `GET/PUT v1/notification/settings/:memberUid/activation-emails`

## 5. Tests

- [x] 5.1 Rules: each skip reason, the 90-day cap across kinds, release on SES failure, concurrent claims
- [x] 5.2 Token, routes, interceptor throttle, handler stamps (self vs other member)
- [x] 5.3 Member and team reads do not return the activity timestamps
