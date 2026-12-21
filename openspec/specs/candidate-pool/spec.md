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

The Candidates launch email (LAB-3728) and in-app modal (LAB-3729) SHALL use one audience rule: a member who is not deleted, not a service account, whose approval is `APPROVED` or `VERIFIED`, and who has a current role on a selected team with `teamLead` true or a role title that contains "founder" in any letter case. The selected teams SHALL be the PL Portfolio teams, set in one place. Reasons that only stop an email (no address, opted out, already sent) SHALL NOT be part of the rule.

#### Scenario: A lead or a founder

- **GIVEN** approved members of a PL Portfolio team: a lead with no role title, and members titled "Co-Founder", "cofounder" and "FOUNDER" with no lead mark
- **WHEN** the audience is read
- **THEN** all of them are in it, each once, also with roles on several selected teams

#### Scenario: Not in the audience

- **GIVEN** a PL Portfolio member with no lead mark and the title "Founding Engineer", one whose founder role has ended, a founder of a team outside the Portfolio, a pending founder, a founder with no approval row and a service account
- **WHEN** the audience is read
- **THEN** none of them is in it

#### Scenario: An opted-out lead

- **GIVEN** a lead of a PL Portfolio team who turned activation emails off
- **WHEN** the audience is read
- **THEN** the lead is in it: no email, but the modal can show

### Requirement: CP-6. A founder-only match is not verified

Members can type their own role title, so a title with "founder" SHALL be treated as unverified. The run SHALL mark each person who has no current role with the lead mark on a selected team (`founderOnly: true`), list them first, and give their total. Before the real run an admin SHALL check them and set the team lead mark on the real founders. The announcement SHALL NOT change who can open the Candidates page (CP-1): a founder without the lead mark cannot open it.

#### Scenario: Founder without the lead mark

- **GIVEN** a member titled "Founder" on a PL Portfolio team, with no lead mark there and an ended lead role on another PL Portfolio team
- **WHEN** the dry run lists them
- **THEN** `founderOnly` is true and `teams` names the team, the title as typed and the reason `founder`

#### Scenario: The admin sets the mark

- **GIVEN** that member after an admin set the lead mark on the role
- **WHEN** the dry run runs again
- **THEN** `founderOnly` is false and the total is one lower

#### Scenario: Founder of one team, lead of another

- **GIVEN** a member titled "Founder" on one PL Portfolio team and the current lead of another
- **WHEN** the dry run lists them
- **THEN** `founderOnly` is false

### Requirement: CP-7. The launch email run

`POST v1/service/candidates-launch-email/run` (service auth) SHALL run the launch email for the audience, or for 1 to 200 given `memberUids` that are in it, and report the others in `notInAudience`. Only `dryRun: false` SHALL send. The response SHALL give the mode, the audience count, `founderOnly`, `wouldSend`, `sent`, `skipped` by reason, `failed` and every recipient, skipped ones too, with no email address. A bad body or an unknown key SHALL get 400.

#### Scenario: Dry run by default

- **WHEN** the route is called with an empty body
- **THEN** the response has mode `dry-run` and the list with the skips a real run would apply, and nothing is sent or recorded

#### Scenario: Sending is off on the environment

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is not `false`
- **WHEN** the route is called with `dryRun: false`
- **THEN** the mode is `env-dry-run` and nothing is sent or recorded; with `IS_EMAIL_ENABLED` off instead, the mode is `preview`

#### Scenario: One recipient fails

- **GIVEN** SES rejects the email to the second of three recipients
- **WHEN** the real run goes
- **THEN** the other two get it, the second is `failed`, and the next run sends only to the second

#### Scenario: A long run

- **WHEN** a run goes on after the HTTP request ended
- **THEN** the log has each recipient's result as it happened and a summary line with the `founderOnly` total, without email addresses

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "dryRun": false, "memberUid": ["m1"] }`
- **THEN** it answers 400 and sends nothing
