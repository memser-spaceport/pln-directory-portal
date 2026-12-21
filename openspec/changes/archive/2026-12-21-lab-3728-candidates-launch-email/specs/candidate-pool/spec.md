## ADDED Requirements

### Requirement: CP-5. The launch announcement audience

The Candidates launch email (LAB-3728) and in-app modal (LAB-3729) SHALL go only to people with the team lead mark (`teamLead` true) on a current role on a selected team: a member who is not deleted, not a service account, whose approval is `APPROVED` or `VERIFIED` and whose access level is not `Rejected` (an empty access level is allowed, as for every other activation email). A role title with "founder" SHALL NOT be enough. The selected teams SHALL be the PL Portfolio teams that are not deleted (status not `INACTIVE`), set in one place. A role on a deleted team SHALL NOT count, in the gate, in the list and in the teams shown for a person. The one gate `CandidatesLaunchAudienceService.includes` SHALL decide it for the modal and for each email, right before it goes, also for a person named in `memberUids` and when the mark was removed after the list was read. Reasons that only stop an email (no address, opted out, already sent) SHALL NOT be part of the rule. The dry-run list (`list`) is wider: it also has the people only a "founder" title brings in (CP-6), so an admin can mark them.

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
- **THEN** the first three are not in it (`notInAudience` for the named ones, and a team deleted after the list was read is `skipped` with `not-lead`), the last is in it with the live team only, and the lead of a deleted Portfolio team still opens the Candidates page (CP-1)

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

### Requirement: CP-6. A founder-only match is not verified

Members can type their own role title, so a title with "founder" SHALL be treated as unverified and SHALL NOT get the email or the modal (CP-5). The run SHALL still list each person who has a founder title and no current role with the lead mark on a selected team (a role on a deleted team does not count, CP-5) (`founderOnly: true`, status `skipped`, reason `not-lead`), first, and give their total in `founderOnly`; they are not part of `audience`. Before the real run an admin SHALL check them and set the team lead mark on the real founders; they get the next run. The announcement SHALL NOT change who can open the Candidates page (CP-1): page access does not change, and a founder without the lead mark cannot open it.

#### Scenario: Founder without the lead mark

- **GIVEN** a member titled "Founder" on a PL Portfolio team, with no lead mark there and an ended lead role on another PL Portfolio team
- **WHEN** the dry run lists them
- **THEN** `founderOnly` is true, `teams` names the team, the title as typed and the reason `founder`, and the person is `skipped` with `not-lead`

#### Scenario: The admin sets the mark

- **GIVEN** that member after an admin set the lead mark on the role
- **WHEN** the dry run runs again
- **THEN** `founderOnly` is false, the total is one lower and `audience` one higher

#### Scenario: Founder of one team, lead of another

- **GIVEN** a member titled "Founder" on one PL Portfolio team and the current lead of another
- **WHEN** the dry run lists them
- **THEN** `founderOnly` is false and they get the email

#### Scenario: A founder named in memberUids

- **GIVEN** a founder-only member named in `memberUids` of a real run
- **WHEN** the run goes
- **THEN** no email is sent and no send is recorded, the member is `skipped` with `not-lead` and is not in `notInAudience`

#### Scenario: The mark is removed after the list was read

- **GIVEN** a lead who is in the list, and an admin removes the mark before their turn
- **WHEN** the real run reaches them
- **THEN** no email is sent to them and they are `skipped` with `not-lead`, with `founderOnly` false

### Requirement: CP-7. The launch email run

`POST v1/service/candidates-launch-email/run` (service auth) SHALL run the launch email for everyone with the lead mark (`allMembers: true`), or for 1 to 200 given `memberUids`, and report those that are neither in the audience nor `founderOnly` in `notInAudience`. Only `dryRun: false` SHALL send. A real run (`dryRun: false`, also when `ACTIVATION_EMAIL_DRY_RUN` makes it `env-dry-run`) SHALL name its scope with exactly one of `memberUids` or `allMembers: true`, else 400: a `memberUids` that is `undefined` is dropped from the JSON, and the run would go to everyone. A dry run needs neither; `memberUids` together with `allMembers` SHALL get 400. The response SHALL give the mode, `audience` (the people with the lead mark), `founderOnly` (the listed people without it, not part of `audience`), `wouldSend`, `sent`, `skipped` by reason, `failed`, `sendUnconfirmed` (of `failed`) and every listed recipient, skipped ones too, with no email address. A bad body or an unknown key SHALL get 400.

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
