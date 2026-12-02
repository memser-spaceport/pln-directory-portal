# activation-emails Specification

## Purpose

TBD - created by archiving change lab-3506-activation-email-rules. Update Purpose after archive.

## Requirements

### Requirement: Activation emails share one send path

Every activation email (LAB-3399: F1, J3 and any later one) SHALL be sent through `ActivationEmailService.send`, which applies the send rules below, renders the shared footer and adds the stop headers (LAB-3506). The service SHALL return `sent`, `skipped` with a reason (`no-email`, `opted-out`, `came-back`, `profile-updated`, `cap`), `failed`, or the dry-run / preview result. With `ACTIVATION_EMAIL_DRY_RUN` on (the default) or `IS_EMAIL_ENABLED` off, nothing SHALL be sent or recorded. A real send without `ACTIVATION_EMAIL_TOKEN_SECRET` SHALL throw before any email goes out.

#### Scenario: Dry run by default

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** an activation email is sent for an eligible member
- **THEN** the email is logged, SES is not called and no send is recorded

### Requirement: One activation email per person per 90 days

A member SHALL get at most one activation email, of any kind, in any 90 days. Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted. There SHALL be no per-email 30-day or same-week rule.

#### Scenario: A second kind within 90 days

- **GIVEN** a member got F1 40 days ago
- **WHEN** J3 is sent for that member
- **THEN** it is skipped with reason `cap`

#### Scenario: After 90 days

- **GIVEN** a member's last activation email was 91 days ago
- **WHEN** an activation email is sent for that member
- **THEN** it is sent and recorded

#### Scenario: SES fails

- **WHEN** SES rejects an activation email
- **THEN** the result is `failed` and no send row is left for it

### Requirement: 90-day pause after a profile update

For a profile-prompt email, a member whose `profileUpdatedAt` is within 90 days SHALL be skipped with reason `profile-updated`. For an email about a team (F1, `teamUid` given), the team's `profileUpdatedAt` within 90 days SHALL also skip it. `MemberActivity.profileUpdatedAt` SHALL be set when the signed-in member edits their own profile through the app: `PUT v1/member/:uid`, `PATCH v1/members/:uid`, `PATCH members/:uid/self-role`, `DELETE members/:uid/image`, `PUT members/:uid/investor-profile`, the `v1/member-experiences` create, update and delete routes, and `POST members/:uid/cv-imports/apply`. `TeamActivity.profileUpdatedAt` SHALL be set when a signed-in member of the team (any team role) edits the team through the app: `PUT v1/teams/:uid`, `PATCH v1/teams/:uid/profile-update`, the team asks route, a deal submission for the team, and an IRL guest add or edit that carries the team. Background jobs, the back office, MCP tools, an admin editing another member's profile and a directory admin editing a team they are not a member of SHALL NOT set them.

#### Scenario: Team updated last month

- **GIVEN** a team lead's team has `profileUpdatedAt` 30 days ago
- **WHEN** F1 is sent for that team
- **THEN** it is skipped with reason `profile-updated`

#### Scenario: An admin edit of someone else's team is not a team update

- **GIVEN** a directory admin who is not a member of a team
- **WHEN** the admin edits that team with `PUT v1/teams/:uid`
- **THEN** the team's `profileUpdatedAt` does not change

#### Scenario: Enrichment is not an update

- **WHEN** member enrichment rewrites a member's bio
- **THEN** `profileUpdatedAt` does not change

### Requirement: Skip members who came back or opted out

Right before each send, a member SHALL be skipped with reason `came-back` when the caller gives a `notSeenSince` and `lastSeenAt` is at or after it, and with reason `opted-out` when `NotificationSetting.activationEmailsEnabled` is false. A caller that gives `notSeenSince: null` SHALL get no came-back check. A member without a setting row has activation emails on. `MemberActivity.lastSeenAt` SHALL be set for the signed-in member of any request that a member token guard validated, at most once an hour per member, without delaying or failing the request. Routes under `/mcp` and service-to-service routes SHALL NOT set it.

#### Scenario: Came back yesterday

- **GIVEN** a member was picked as inactive since 30 days ago and visited LabOS yesterday
- **WHEN** the activation email is sent
- **THEN** it is skipped with reason `came-back`

#### Scenario: No came-back check

- **GIVEN** a member who visited LabOS yesterday
- **WHEN** an activation email is sent for them with `notSeenSince: null`
- **THEN** it is not skipped with reason `came-back`

#### Scenario: Throttled

- **GIVEN** a member's `lastSeenAt` was set 10 minutes ago
- **WHEN** the member makes another signed-in request
- **THEN** no database write happens for `lastSeenAt`

### Requirement: Activity timestamps are not in member or team reads

`lastSeenAt` and `profileUpdatedAt` SHALL be stored in `MemberActivity` and `TeamActivity`, not as Member or Team columns, and no member or team read route SHALL return them.

#### Scenario: Member profile read

- **GIVEN** a member with a `lastSeenAt`
- **WHEN** anyone reads `GET v1/members/:uid`
- **THEN** the response has no `lastSeenAt`, `profileUpdatedAt` or `activity`

### Requirement: Stop these emails

Every activation email SHALL end with the footer "Cheers, The LabOS Team", "You received this email because you are a member of the Protocol Labs network." and the links "Manage preferences" to `${WEB_UI_BASE_URL}/settings/email` and "Unsubscribe" to `${WEB_UI_BASE_URL}/settings/email/stop?token=<token>` (Figma "Activation email / Footer", changed after LAB-3506; LAB-3504). The token SHALL be signed with `ACTIVATION_EMAIL_TOKEN_SECRET`, carry purpose `activation-emails-stop`, the member uid and `emailHash` (the first 16 hex characters of sha256 of the trimmed, lower-cased recipient email; never the email itself), and be valid for 365 days. The email SHALL carry `List-Unsubscribe: <${WEB_API_BASE_URL}/v1/activation-emails/stop?token=<token>>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.

`POST v1/activation-emails/stop` SHALL take the token from the JSON body or the `token` query, set `activationEmailsEnabled` to false and return `{ email, activationEmailsEnabled: false }`, without sign-in. `email` SHALL be the member's current email only when it hashes to the token's `emailHash`; otherwise (the member changed email since, or the token has no `emailHash`) it SHALL be null. `POST v1/activation-emails/resume` SHALL do the same with true. A bad, expired or wrong-purpose token SHALL get 401; an unknown member 404. Repeating either call SHALL succeed. Stopping SHALL change no other email setting. PostHog SHALL get `activation-emails-stopped` / `activation-emails-resumed` with `via` (`link`, `list-unsubscribe`, `settings`) when the value changes.

#### Scenario: The footer links

- **WHEN** any activation email is rendered
- **THEN** its footer has "Manage preferences" to the email settings page and "Unsubscribe" to the stop page with the member's token, and no "Stop these emails" line

#### Scenario: One click stops them

- **GIVEN** a valid stop token
- **WHEN** the page posts it to `v1/activation-emails/stop`
- **THEN** the member's activation emails are off and the response has their email
- **AND** their digest and other email settings are unchanged

#### Scenario: A stop link from an old mailbox does not reveal the new email

- **GIVEN** a stop token issued to the member's old email, and the member has since changed email
- **WHEN** the page posts it to `v1/activation-emails/stop`
- **THEN** the member's activation emails are off and the response `email` is null

#### Scenario: Gmail one-click unsubscribe

- **WHEN** a mail client posts `List-Unsubscribe=One-Click` to the List-Unsubscribe URL
- **THEN** the member's activation emails are off

#### Scenario: Turn them back on

- **GIVEN** a member stopped activation emails
- **WHEN** the page posts the same token to `v1/activation-emails/resume`
- **THEN** activation emails are on again, still under the 90-day cap

### Requirement: Preference in email settings

`GET` and `PUT v1/notification/settings/:memberUid/activation-emails` SHALL read and set `{ activationEmailsEnabled }` for the signed-in member themself (403 for anyone else), like the suggested-candidates preference.

#### Scenario: Turned off in settings

- **WHEN** a signed-in member sets `activationEmailsEnabled` to false for themself
- **THEN** activation emails are skipped for them with reason `opted-out`

### Requirement: A sent activation email is tracked

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `investorCount`, `missing`). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

#### Scenario: F1 sent

- **WHEN** F1 is sent to a team lead about Acme with 3 viewers, 1 investor and missing focus areas
- **THEN** PostHog gets `activation-email-sent` with `kind: team-viewers`, Acme's uid, `viewerCount: 3`, `investorCount: 1` and `missing: ["focusAreas"]`

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** F1 runs
- **THEN** no `activation-email-sent` event is tracked
