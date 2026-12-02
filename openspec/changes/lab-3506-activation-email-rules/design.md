## Context

The weekly suggested-candidates email (LAB-2850, `job-match/`) is the model: rendered in the API, sent with `AwsService.sendHtmlEmail`, a preference column on `NotificationSetting` (absent row = on), a signed `v1.<payload>.<hmac>` token and a public FE landing page.

## Decisions

### lastSeenAt: one global interceptor

Guards run before interceptors. The token guards (`UserTokenValidation`, `UserTokenCheckGuard` and its optional variants, `UserAccessTokenValidateGuard`) set `request.userEmail`. A global `APP_INTERCEPTOR` (`LastSeenInterceptor`) reads it after the guards and, without blocking the request, runs:

```sql
UPDATE "Member" SET "lastSeenAt" = now()
WHERE lower(email) = lower($1) AND "deletedAt" IS NULL
  AND ("lastSeenAt" IS NULL OR "lastSeenAt" < now() - interval '1 hour')
```

An in-memory map (email → last write, capped at 10,000 entries) skips the query for an hour per pod. Errors are logged, never thrown. Every signed-in page load calls `GET v1/members/:uid` (UserInfoChecker, OptionalUserTokenCheckGuard), so each visit is seen. Routes under `/mcp` and service-to-service routes do not count: using LabOS through an AI client is not coming back to the site.

### profileUpdatedAt: in the handlers, not in `updateMemberByUid`

`MembersService.updateMemberByUid` is also called by IRL RSVP code, an internal route and MCP tools, so it cannot tell a member's own edit from other writes. `ProfileActivityService.memberEdited(memberUid)` / `teamEdited(teamUid)` are called by the route handlers after a successful write.

Member (only when the signed-in member edits their own profile): `PUT v1/member/:uid`, `PATCH v1/members/:uid`, `PATCH members/:uid/self-role`, `DELETE members/:uid/image`, `PUT members/:uid/investor-profile`, the three `v1/member-experiences` routes, `POST members/:uid/cv-imports/apply`. Not the email change.

Team (any signed-in member editing through the app): `PUT v1/teams/:uid`, `PATCH v1/teams/:uid/profile-update`, the team asks route, `POST v1/deals/submissions` (the submitter's team), and the IRL guest routes `POST v1/irl/locations/:uid/events/guests` and `PATCH .../guests/me` when they carry a `teamUid` (F1's "events you're going to"). Not `enrichment-review`, not the back office, not MCP.

### The send: claim, send, release

`ActivationEmailService.send({ memberUid, kind, notSeenSince, profilePrompt, teamUid?, subject, preheader, html(stopUrl), text(stopUrl) })`:

1. Load the member. Skip `no-email` (no email, `hasInactiveEmail`, deleted).
2. Skip `opted-out` when `activationEmailsEnabled` is false.
3. Skip `came-back` when `lastSeenAt >= notSeenSince` (the caller's inactivity cut-off, checked right before the send).
4. Skip `profile-updated` when `profilePrompt` and `Member.profileUpdatedAt` (or `Team.profileUpdatedAt` for `teamUid`) is within 90 days.
5. Claim: in one transaction with `pg_advisory_xact_lock(hashtext(memberUid))`, skip `cap` when an `ActivationEmailSend` row for the member is within 90 days, else insert one. Two senders can't both claim.
6. Send through SES with the footer and the headers. On an SES error, delete the claimed row and return `failed`.

Modes as in suggested-candidates: `dry-run` (`ACTIVATION_EMAIL_DRY_RUN`, default on: log, no claim), `preview` (`IS_EMAIL_ENABLED` off: no claim), `send`. Without `ACTIVATION_EMAIL_TOKEN_SECRET` a real send throws: no email goes out without a working stop link.

### Stop link

Token: `v1.<base64url {purpose:'activation-emails-stop', memberUid, iat}>.<hmac-sha256>`, own secret, max age 365 days (a stop link in an old email must still work). The footer link is `${WEB_UI_BASE_URL}/settings/email/stop?token=…&utm_source=activation_email&utm_medium=email`. The FE page posts the token on load.

`List-Unsubscribe: <${WEB_API_BASE_URL}/v1/activation-emails/stop?token=…>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). Mail clients POST there with a form body, so the stop route reads the token from the query or the JSON body.

### Copy

The ticket's open question ("suggested-action" vs "activation") stays open. The page copy follows the ticket ("suggested-action emails"); the API uses "activation" in code only.

## Risks

- `lastSeenAt` and `profileUpdatedAt` start empty: on release day nobody has "come back" and nobody is paused. F1/J3 senders must pick their cohort with that in mind (e.g. treat a null `lastSeenAt` as inactive only for members older than the cut-off).
- A mail scanner that runs page scripts could stop the emails. "Turn them back on" undoes it.
