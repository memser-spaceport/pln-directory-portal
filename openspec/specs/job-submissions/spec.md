# job-submissions Specification

## Purpose

Approved members submit a role for review. A Directory Admin approves or rejects it. A team lead or a Directory Admin can edit a form submission, and can hide or restore a manual or enriched role.

## Requirements

### Requirement: JS-1. Submit a role

`POST /v1/job-openings/submissions` SHALL require a signed-in member. A caller who is not a Directory Admin SHALL be refused unless member approval is `APPROVED`, the caller is not a Job Aspirant, and the caller has a current membership on `teamUid`. A Directory Admin SHALL submit for any existing team. Access level SHALL NOT be checked. A missing team SHALL be 404. An empty description, or one longer than 15000 characters after sanitizing, SHALL be 422. The row SHALL be stored as `OPEN` and SHALL NOT create a `JobOpening`. `applyUrl` SHALL be optional. An empty value SHALL store no link. A value with no protocol SHALL be stored with `https://`. The stored value SHALL be an http or https URL of at most 2000 characters, and any other value SHALL be 422.

After the row is stored, the API SHALL post one Telegram Asks message through the existing Asks transport (LAB-3603 R10). The message SHALL hold the role title, the team name and the link `<web base>/teams/<teamUid>?jobs=in-review`. It SHALL NOT hold the author or other member data. The submission SHALL NOT wait for the post. A failed post SHALL be logged and SHALL NOT fail the submission. An edit, a decision or a send back to review SHALL NOT post.

#### Scenario: An approved member who is not a lead

- **GIVEN** an approved member of the team who is not a Job Aspirant
- **WHEN** the member submits a complete role
- **THEN** the API stores one `OPEN` submission and creates no job

#### Scenario: A Job Aspirant

- **GIVEN** an approved Job Aspirant who is a current member of the team
- **WHEN** the member submits a role
- **THEN** the API returns 403

### Requirement: JS-2. Who sees submitted roles

`GET /v1/job-openings/submissions` SHALL return submissions for the caller's current teams when the caller is `APPROVED`, including a Job Aspirant. A Directory Admin SHALL receive every team's submissions. Anyone else SHALL receive an empty list, or 401 when signed out. `CLOSED` rows SHALL be returned only to a lead of that team or a Directory Admin. The public jobs list SHALL NOT include these rows.

`GET /v1/job-openings/submission-teams` SHALL return the caller's current teams.

#### Scenario: A verified member who is not a lead

- **GIVEN** a member whose approval state is `VERIFIED` and who leads no team
- **WHEN** the member lists submissions
- **THEN** the list is empty

### Requirement: JS-3. Approve or reject

`PATCH /v1/job-openings/submissions/:uid` with `{ status: APPROVED | REJECTED }` SHALL be Directory Admin only. Approve SHALL be allowed while the submission is `OPEN` or `REJECTED`. Approve SHALL create one `JobOpening` with `managedBy MANUAL`, `status CONFIRMED`, `publishedAt` now, `sourceLink` equal to the submission's posting link (or null when the link was omitted), and `dedupKey` `manual:<submissionUid>`. A second approve SHALL NOT create a second job. Reject SHALL be allowed only while the submission is `OPEN`. Reject SHALL store `REJECTED` and SHALL create no job. A decision that is not one of those cases SHALL be 409. `{ status: OPEN }` SHALL send a `REJECTED` submission back to review. A Directory Admin, a current team lead, or an approved current member who is not a Job Aspirant SHALL be allowed to send it back. Anyone else SHALL receive 403. A submission that is already `OPEN` SHALL stay `OPEN`. An approved submission SHALL NOT return to review.

The public role DTO SHALL include `isManual`, true only when `managedBy` is `MANUAL`.

#### Scenario: Approve once

- **GIVEN** an `OPEN` submission
- **WHEN** a Directory Admin approves it twice
- **THEN** one manual job exists and the second call does not create another

### Requirement: JS-4. Edit

A current team lead or a Directory Admin SHALL edit the six form fields and the optional posting link on a submission. The submission status SHALL NOT change. When a job is linked, the same fields SHALL update on that job. An empty posting link SHALL set `sourceLink` to null. `managedBy`, `status`, and `inactiveAt` SHALL stay as they are. A member who is not a lead and not a Directory Admin SHALL receive 403. Enriched and integration rows SHALL have no edit.

#### Scenario: A live role stays live

- **GIVEN** an approved submission whose job is public
- **WHEN** a team lead edits the title
- **THEN** the submission stays `APPROVED` and the job stays public

### Requirement: JS-5. Hide and restore

`PATCH /v1/job-openings/:uid/inactive` SHALL be a current team lead or a Directory Admin. `managedBy` `INTEGRATION` SHALL be 403. `inactive: true` SHALL set `inactiveAt`. `inactive: false` SHALL clear `inactiveAt`. When the job status is still public, it SHALL set `publishedAt` to now. When the job status is hidden, it SHALL set `restoredAt` and SHALL NOT change `publishedAt`.

Public reads, saved jobs, For you, alerts, team hiring counts, and the crawl index SHALL exclude `inactiveAt` not null. The crawler ingest SHALL NOT write `inactiveAt` or `restoredAt`.

The private list SHALL include inactive enriched rows, and enriched rows brought back after the crawler closed them, for that team's lead and for a Directory Admin.

#### Scenario: Bring back a closed role

- **GIVEN** an enriched role with `inactiveAt` set and a hidden status
- **WHEN** a team lead brings it back
- **THEN** `inactiveAt` is cleared, `publishedAt` is unchanged, and the private list shows Closed
