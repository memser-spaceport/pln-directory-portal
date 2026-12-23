## MODIFIED Requirements

### Requirement: CP-7. The launch email run

`POST v1/service/candidates-launch-email/run` (service auth) SHALL run the launch email for everyone with the lead mark (`allMembers: true`), or for 1 to 200 given `memberUids`, and report those that are neither in the audience nor `founderOnly` in `notInAudience`. Only `dryRun: false` SHALL send. A real run (`dryRun: false`, also when `ACTIVATION_EMAIL_DRY_RUN` makes it `env-dry-run`) SHALL name its scope with exactly one of `memberUids` or `allMembers: true`, else 400: a `memberUids` that is `undefined` is dropped from the JSON, and the run would go to everyone. A dry run needs neither; `memberUids` together with `allMembers` SHALL get 400. The response SHALL give the mode, `audience` (the people with the lead mark), `founderOnly` (the listed people without it, not part of `audience`), `wouldSend`, `sent`, `skipped` by reason, `failed`, `sendUnconfirmed` (of `failed`) and every listed recipient, skipped ones too, with no email address. Each recipient SHALL have `variant`, the "why you get this" sentence of their email (LAB-3738): `one-team`, `several-teams` or `no-open-roles`, and null for `founderOnly` people, who get no email. `variants` SHALL count them over the recipients that are `would-send` or `sent`, so the three numbers add up to `wouldSend` + `sent`; the summary log line has them too, without names. The open roles SHALL be read once per run, for all led teams, before the first email. A bad body or an unknown key SHALL get 400.

#### Scenario: Dry run by default

- **WHEN** the route is called with an empty body
- **THEN** the response has mode `dry-run` and the list with the skips a real run would apply, and nothing is sent or recorded

#### Scenario: Sending is off on the environment

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is not `false`
- **WHEN** the route is called with `dryRun: false`
- **THEN** the mode is `env-dry-run` and nothing is sent or recorded; with `IS_EMAIL_ENABLED` off instead, the mode is `preview`

#### Scenario: One recipient fails

- **GIVEN** SES rejects the email (a 4xx) to the second of three recipients
- **WHEN** the real run goes
- **THEN** the other two get it, the second is `failed`, and the next run sends only to the second

#### Scenario: A real run with no scope

- **WHEN** the route gets `{ "dryRun": false }`, or `{ "dryRun": false, "memberUids": undefined }` as JSON
- **THEN** it answers 400 saying it needs `memberUids` or `allMembers: true`, and sends nothing

#### Scenario: Variants with a skipped person

- **GIVEN** a lead of one team with an open role, a lead with no open role, and an opted-out lead of one team with an open role
- **WHEN** the dry run goes
- **THEN** `variants` is one `one-team`, none `several-teams` and one `no-open-roles`, `wouldSend` is 2, and the opted-out lead still has the `variant` `one-team`

#### Scenario: The open roles cannot be read

- **WHEN** the read of the open roles fails
- **THEN** the run fails and no email goes out

#### Scenario: SES does not answer

- **GIVEN** SES answers a 5xx, times out or the connection is lost while sending to one recipient
- **WHEN** the real run goes
- **THEN** that recipient is `failed` with reason `send-unconfirmed`, counted in `sendUnconfirmed`, the send record is kept, and the next run skips them as `already-sent`

#### Scenario: A long run

- **WHEN** a run goes on after the HTTP request ended
- **THEN** the log has each recipient's result as it happened and a summary line with the `founderOnly` total, without email addresses

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "dryRun": false, "memberUid": ["m1"] }`
- **THEN** it answers 400 and sends nothing
