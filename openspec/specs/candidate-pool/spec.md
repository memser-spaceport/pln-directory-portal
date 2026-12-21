# candidate-pool Specification

## Purpose

A current lead of a PL Portfolio team, or a Directory Admin, can browse Job Aspirants on the Job Board. The pool is not the Suggested candidates list and not a role's applicants.

## Requirements

### Requirement: CP-1. Who can open the pool

`GET /v1/candidate-pool/access` SHALL require a signed-in member. It SHALL return `canAccess: true` when the caller is a Directory Admin or has a current team-lead role on a team whose community affiliation is `PL Portfolio`. A current role has `teamLead` true and `endDate` null or not yet passed. Everyone else SHALL receive `canAccess: false`. This route SHALL NOT return 403.

`GET /v1/candidate-pool` SHALL return 403 when `canAccess` would be false. A direct call without a session SHALL return 401.

#### Scenario: A portfolio team lead

- **GIVEN** a current team lead of a PL Portfolio team
- **WHEN** the lead calls `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is true and `leadTeams` includes that team

#### Scenario: A signed-in member who is not a lead

- **GIVEN** an approved member who leads no PL Portfolio team and is not a Directory Admin
- **WHEN** the member calls `GET /v1/candidate-pool`
- **THEN** the API returns 403

### Requirement: CP-2. Who is in the pool

The list SHALL include a member who has the `job_aspirant` policy, is not deleted, is not `REJECTED`, and whose `jobSearchStatus` is not `NOT_LOOKING`. A null status SHALL be included. The member SHALL be included whether or not they applied to a role. A member without the `job_aspirant` policy SHALL NOT be included.

The default order SHALL put the higher profile completeness first. Completeness SHALL count bio, at least three skills, at least one experience, an uploaded CV, a LinkedIn or GitHub handle, a location, and a title. Ties SHALL break by `createdAt` descending, then `uid` descending. The response SHALL include `completenessScore` for the client sort. The client SHALL NOT render the score.

`leadTeams` SHALL list each portfolio team the caller currently leads, with that team's live open roles (`publishedAt` set, `inactiveAt` null, status not hidden). A Directory Admin who leads no such team SHALL receive an empty `leadTeams`.

#### Scenario: An aspirant who has not applied

- **GIVEN** a Job Aspirant with `jobSearchStatus` null and no job application
- **WHEN** an eligible viewer lists the pool
- **THEN** the aspirant is in `candidates`

#### Scenario: A member who is not an aspirant

- **GIVEN** an approved member with no `job_aspirant` policy
- **WHEN** an eligible viewer lists the pool
- **THEN** that member is not in `candidates`

#### Scenario: Not looking

- **GIVEN** a Job Aspirant with `jobSearchStatus` `NOT_LOOKING`
- **WHEN** an eligible viewer lists the pool
- **THEN** that aspirant is not in `candidates`

### Requirement: CP-3. Reach out

`POST /v1/candidate-pool/:memberUid/reach-out` SHALL require pool access. The body SHALL be `{ message }` with 1 to 1000 characters after trim. The target SHALL be a member who would appear in the pool and who has an email. Otherwise the API SHALL return 404, or 400 when the email is missing. The API SHALL send one email to the candidate with the sender's name, role, team when they lead one, profile link, and the message. Reply-To SHALL be the sender's email. The email SHALL NOT include the candidate's job-search status.

#### Scenario: A lead writes to an aspirant

- **GIVEN** a portfolio team lead and an eligible aspirant with an email
- **WHEN** the lead sends a message
- **THEN** the API returns `{ sent: true }` and sends one email

### Requirement: CP-4. CV access

`GET /v1/members/:uid/cv-imports/latest` SHALL allow a current PL Portfolio team lead to read the CV when `:uid` is a member who would appear in the pool. Existing rules for the member, a Directory Admin, and a team lead of an applicant SHALL stay. Anyone else SHALL receive 403.

#### Scenario: A portfolio lead opens a pool CV

- **GIVEN** a current PL Portfolio team lead and a pool Job Aspirant with a stored CV
- **WHEN** the lead requests that member's latest CV
- **THEN** the API returns the file and a signed URL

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

### Requirement: CP-8. The launch modal read

`GET v1/candidate-pool/announcement` (signed-in member, no cache) SHALL return `{ "show": boolean }` for the Candidates launch modal (LAB-3729). `show` SHALL be true only while the setting `CANDIDATES_LAUNCH_MODAL_ENABLED` is `true` (after trim and lower case, read on each request; anything else, unset included, is off; a new value needs a redeploy), the viewer is in the launch audience (`CandidatesLaunchAudienceService.includes`, CP-5) and `Member.uiFlags.candidates_announcement` is not true. Everyone else SHALL get `{ "show": false }`, a member who is not found and a Directory Admin outside the launch audience included; the route SHALL NOT answer 403 or 404. A request with no session SHALL get 401 from the guard. The flag is set by the frontend through `PATCH v1/members/:uid/ui-flags` when the member closes the modal; the backend only reads it. While the setting is off the route SHALL answer `{ "show": false }` before any database read, and still needs a session (401 without one). The flags SHALL be read first, and the audience SHALL NOT be queried when the flag is already set. The read SHALL NOT change who can open the Candidates page (CP-1). Nothing else SHALL read the setting: not the launch email run (CP-7), not `includes()`, not access to the page.

#### Scenario: In the launch audience, not seen

- **GIVEN** a member in the launch audience whose `uiFlags` is null or has other keys only
- **WHEN** the member reads the route
- **THEN** `show` is true

#### Scenario: Already seen

- **GIVEN** a member in the launch audience whose `uiFlags` has `candidates_announcement: true`
- **WHEN** the member reads the route
- **THEN** `show` is false and the audience is not queried

#### Scenario: Not in the launch audience

- **GIVEN** a member outside the launch audience, a Directory Admin among them, or a session whose member is not found
- **WHEN** the route is read
- **THEN** `show` is false, with status 200

#### Scenario: The switch is off

- **GIVEN** `CANDIDATES_LAUNCH_MODAL_ENABLED` is unset, empty, `false` or `1`, and a member in the launch audience has not seen the modal
- **WHEN** the member reads the route
- **THEN** `show` is false, with status 200, and no database read is made; with the value `true`, `true` with spaces around it or `True` the route answers as in the other scenarios
