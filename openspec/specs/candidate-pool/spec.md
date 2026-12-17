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
