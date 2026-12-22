## MODIFIED Requirements

### Requirement: CP-5. The launch announcement audience

The Candidates launch email (LAB-3728) and in-app modal (LAB-3729) SHALL go only to people with the team lead mark (`teamLead` true) on a current role on a selected team who are not Job Aspirants (CP-9): a member who is not deleted, not a service account, whose approval is `APPROVED` or `VERIFIED` and whose access level is not `Rejected` (an empty access level is allowed, as for every other activation email). A founder or recruiting role title SHALL NOT be enough (CP-6). The selected teams SHALL be the PL Portfolio teams that are not deleted (status not `INACTIVE`), set in one place. A role on a deleted team SHALL NOT count, in the gate, in the list and in the teams shown for a person. The one gate `CandidatesLaunchAudienceService.includes` SHALL decide it for the modal and for each email, right before it goes, also for a person named in `memberUids` and when the mark was removed after the list was read. A person SHALL count once, whatever the number of their teams and roles: one email and one modal. Reasons that only stop an email (no address, opted out, already sent) SHALL NOT be part of the rule. The dry-run list (`list`) is wider: it also has the people only a role title brings in (CP-6) and the Job Aspirants with a qualifying role (CP-9).

#### Scenario: A lead

- **GIVEN** approved members of a PL Portfolio team: a lead with no role title, one titled "CTO", one titled "Founder", and one who leads a second selected team only
- **WHEN** the audience is read
- **THEN** all of them are in it, each once, also with roles on several selected teams

#### Scenario: Not in the audience

- **GIVEN** a PL Portfolio member with no lead mark and the title "Founding Engineer", one whose lead role has ended, a lead of a team outside the Portfolio, a pending lead, a lead with no approval row, a lead whose access level is `Rejected` and a service account
- **WHEN** the audience is read
- **THEN** none of them is in it

#### Scenario: A deleted team

- **GIVEN** a lead (and a person titled "Founder") only on a deleted PL Portfolio team, a lead of a deleted team outside the Portfolio, and a lead of one deleted and one live PL Portfolio team
- **WHEN** the audience is read, the gate is asked, or a run names them in `memberUids`
- **THEN** the first three are not in it (`notInAudience` for the named ones, and a team deleted after the list was read is `skipped` with `left-audience`), the last is in it with the live team only, and the lead of a deleted Portfolio team still opens the Candidates page (CP-1)

#### Scenario: A founder title without the mark

- **GIVEN** members titled "Co-Founder", "cofounder" and "FOUNDER" on a PL Portfolio team with no lead mark, and one who has the mark only on a team outside the Portfolio
- **WHEN** the audience is read
- **THEN** none of them is in it, and the dry-run list has all of them

#### Scenario: No access level

- **GIVEN** an approved lead whose access level is empty
- **WHEN** the audience is read
- **THEN** the lead is in it

#### Scenario: An opted-out lead

- **GIVEN** a lead of a PL Portfolio team who turned activation emails off
- **WHEN** the audience is read
- **THEN** the lead is in it: no email, but the modal can show

### Requirement: CP-7. The launch email run

`POST v1/service/candidates-launch-email/run` (service auth) SHALL run the launch email for everyone in the audience (`allMembers: true`), or for 1 to 200 given `memberUids`, and report those that are not listed in `notInAudience`. Only `dryRun: false` SHALL send. A real run (`dryRun: false`, also when `ACTIVATION_EMAIL_DRY_RUN` makes it `env-dry-run`) SHALL name its scope with exactly one of `memberUids` or `allMembers: true`, else 400: a `memberUids` that is `undefined` is dropped from the JSON, and the run would go to everyone. A dry run needs neither; `memberUids` together with `allMembers` SHALL get 400. The response SHALL give the mode, `audience` (the listed people who are not `title-only` or `job-aspirant`, so it equals `wouldSend` + `sent` + `failed` + the other skips), `wouldSend`, `sent`, `skipped` by reason, `failed`, `sendUnconfirmed` (of `failed`) and every listed recipient, skipped ones too, with the reasons per team (`lead`, `founder`, `recruiter`) and no email address. Each recipient SHALL have `variant`, the "why you get this" sentence of their email (LAB-3738): `one-team`, `several-teams` or `no-open-roles`, and null for `title-only` and `job-aspirant` people, who get no email. `variants` SHALL count them over the recipients that are `would-send` or `sent`, so the three numbers add up to `wouldSend` + `sent`; the summary log line has them too, without names. The open roles SHALL be read once per run, for all led teams, before the first email. A bad body or an unknown key SHALL get 400.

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
- **THEN** the log has each recipient's result as it happened and a summary line with the totals, `skipped` by reason among them, without email addresses

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "dryRun": false, "memberUid": ["m1"] }`
- **THEN** it answers 400 and sends nothing

## REMOVED Requirements

### Requirement: CP-6. A founder-only match is not verified

**Reason**: recruiting titles are listed too, and `founderOnly` / `not-lead` are replaced by the skip reasons `title-only` and `left-audience`.
**Migration**: "CP-6. A title-only match is listed, not sent to".

## ADDED Requirements

### Requirement: CP-6. A title-only match is listed, not sent to

A role title with "founder" (reason `founder`), or with "recruit", "hiring" or "talent" (reason `recruiter`, LAB-3743), anywhere in it and in any case, SHALL put a person with a current role on a selected team in the dry-run list. Members type their own title, so without the lead mark on such a role the title is not verified: the person SHALL NOT get the email or the modal (CP-5) and SHALL be `skipped` with `title-only`, first in the list, not part of `audience`. An admin can set the team lead mark; the person gets the next run.

Which reasons get the email and the modal SHALL be set in one constant (`SENDING_REASONS`), because it is open with the product owner whether a title is enough. The announcement SHALL NOT change who can open the Candidates page (CP-1): a founder or recruiter without the lead mark cannot open it.

#### Scenario: A recruiting title

- **GIVEN** members of a PL Portfolio team titled "Recruiter", "HIRING MANAGER" and "Head of Talent", and one titled "Engineer", none with the lead mark
- **WHEN** the dry run lists the audience
- **THEN** the first three are listed with the reason `recruiter` and `skipped` with `title-only`, and the engineer is not listed

#### Scenario: Founder without the lead mark

- **GIVEN** a member titled "Founder" on a PL Portfolio team, with no lead mark there and an ended lead role on another PL Portfolio team
- **WHEN** the dry run lists them
- **THEN** `teams` names the team, the title as typed and the reason `founder`, and the person is `skipped` with `title-only`

#### Scenario: The admin sets the mark

- **GIVEN** that member after an admin set the lead mark on the role
- **WHEN** the dry run runs again
- **THEN** they are `would-send`, `skipped` has one `title-only` fewer and `audience` is one higher

#### Scenario: Founder of one team, lead of another

- **GIVEN** a member titled "Founder" on one PL Portfolio team and the current lead of another
- **WHEN** the dry run lists them
- **THEN** they are listed once with both teams, and they get one email

#### Scenario: A founder named in memberUids

- **GIVEN** a title-only member named in `memberUids` of a real run
- **WHEN** the run goes
- **THEN** no email is sent and no send is recorded, the member is `skipped` with `title-only` and is not in `notInAudience`

#### Scenario: The mark is removed after the list was read

- **GIVEN** a lead who is in the list, and an admin removes the mark before their turn
- **WHEN** the real run reaches them
- **THEN** no email is sent to them and they are `skipped` with `left-audience`

### Requirement: CP-9. Job Aspirants get no announcement

A member with the Job Aspirant policy SHALL NOT get the launch email or the modal (LAB-3743), also with the team lead mark on a selected team. The gate of CP-5 SHALL apply this for both. A member with no policy assignment SHALL NOT be left out by it. The dry run SHALL list a Job Aspirant who has a qualifying role (lead mark or title) with their reasons, as `skipped` with `job-aspirant`, after the `title-only` people and not part of `audience`. This SHALL NOT change who can open the Candidates page (CP-1).

#### Scenario: A Job Aspirant who leads a team

- **GIVEN** a Job Aspirant with the lead mark on a PL Portfolio team, and another titled "Founder" on it
- **WHEN** a real run goes for everyone or names them in `memberUids`, or they read `GET v1/candidate-pool/announcement`
- **THEN** no email is sent, both are listed as `skipped` with `job-aspirant`, and `show` is false

#### Scenario: No policy, or another one

- **GIVEN** a lead with no policy assignment and a lead with another policy only
- **WHEN** the audience is read
- **THEN** both are in it

#### Scenario: Became a Job Aspirant after the list was read

- **GIVEN** a lead in the list who gets the Job Aspirant policy before their turn
- **WHEN** the real run reaches them
- **THEN** no email is sent and they are `skipped` with `left-audience`

#### Scenario: The Candidates page

- **GIVEN** a Job Aspirant with the lead mark on a PL Portfolio team
- **WHEN** they open the Candidates page
- **THEN** it opens, as before
