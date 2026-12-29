## MODIFIED Requirements

### Requirement: JS-2. Who sees submitted roles

`GET /v1/job-openings/submissions` SHALL return submissions for the caller's current teams when the caller is `APPROVED`, including a Job Aspirant. A Directory Admin SHALL receive every team's submissions. Anyone else SHALL receive an empty list, or 401 when signed out. `CLOSED` rows SHALL be returned only to a lead or an admin of that team or a Directory Admin. The public jobs list SHALL NOT include these rows.

`GET /v1/job-openings/submission-teams` SHALL return the caller's current teams. It SHALL also return `primaryTeamUid` (LAB-3603 R2). `primaryTeamUid` SHALL be the team of the caller's current membership with `mainTeam` true, only when the caller can submit for that team. Otherwise it SHALL be `null`. The match SHALL use the team uid, never the name.

The list SHALL accept `status=IN_REVIEW` and an optional `teamUid` (LAB-3603 R7, R8, R12). The filters SHALL apply before the page and `total`. `status=IN_REVIEW` SHALL read only the submissions that show as In review (`OPEN`, or `APPROVED` with no linked job) and no managed job rows. `teamUid` SHALL only narrow the rows the caller may already see. A team the caller cannot see SHALL return an empty list, not 403. Any other `status` value SHALL be 400. The response shape `{ page, limit, total, items }` SHALL NOT change.

#### Scenario: A Directory Admin lists jobs in review

- **GIVEN** `OPEN` submissions on two teams
- **WHEN** a Directory Admin lists with `status=IN_REVIEW`
- **THEN** the API returns both rows, and `total` counts only rows in review

#### Scenario: A team the caller is not on

- **GIVEN** an approved member of team A
- **WHEN** the member lists with `status=IN_REVIEW&teamUid=<team B>`
- **THEN** the list is empty

#### Scenario: An approved Job Aspirant

- **GIVEN** an approved Job Aspirant who is a current member of the team
- **WHEN** the member lists with `status=IN_REVIEW&teamUid=<team>`
- **THEN** the API returns the team's rows in review, and `primaryTeamUid` is `null`

#### Scenario: A verified member who is not a lead

- **GIVEN** a member whose approval state is `VERIFIED` and who leads no team
- **WHEN** the member lists submissions
- **THEN** the list is empty

### Requirement: JS-3. Approve or reject

`PATCH /v1/job-openings/submissions/:uid` with `{ status: APPROVED | REJECTED }` SHALL be Directory Admin only. Approve SHALL be allowed while the submission is `OPEN` or `REJECTED`. Approve SHALL create one `JobOpening` with `managedBy MANUAL`, `seniority` and `workMode` null when not given, `status CONFIRMED`, `publishedAt` now, `sourceLink` equal to the submission's posting link (or null when the link was omitted), and `dedupKey` `manual:<submissionUid>`. A second approve SHALL NOT create a second job. Reject SHALL be allowed only while the submission is `OPEN`. Reject SHALL store `REJECTED` and SHALL create no job. A decision that is not one of those cases SHALL be 409. `{ status: OPEN }` SHALL send a `REJECTED` submission back to review. A Directory Admin, a current team lead or team admin, or an approved current member who is not a Job Aspirant SHALL be allowed to send it back. Anyone else SHALL receive 403. A submission that is already `OPEN` SHALL stay `OPEN`. An approved submission SHALL NOT return to review.

The public role DTO SHALL include `isManual`, true only when `managedBy` is `MANUAL`.

#### Scenario: Approve once

- **GIVEN** an `OPEN` submission
- **WHEN** a Directory Admin approves it twice
- **THEN** one manual job exists and the second call does not create another

### Requirement: JS-4. Edit

A current team lead, a current team admin or a Directory Admin SHALL edit the form fields and the optional posting link on a submission. The edit body SHALL NOT accept `teamUid`. The edit SHALL use the same required and optional fields as JS-1. An optional field that the edit does not give SHALL be cleared. An omitted `applyUrl` SHALL keep the stored link. The submission status SHALL NOT change. When a job is linked, the same fields SHALL update on that job. An empty posting link SHALL set `sourceLink` to null. `managedBy`, `status`, and `inactiveAt` SHALL stay as they are. A member who is not a lead, not a team admin and not a Directory Admin SHALL receive 403. Enriched and integration rows SHALL have no edit.

#### Scenario: A live role stays live

- **GIVEN** an approved submission whose job is public
- **WHEN** a team lead edits the title
- **THEN** the submission stays `APPROVED` and the job stays public

### Requirement: JS-5. Hide and restore

`PATCH /v1/job-openings/:uid/inactive` SHALL be a current team lead, a current team admin or a Directory Admin. `managedBy` `INTEGRATION` SHALL be 403. `inactive: true` SHALL set `inactiveAt`. `inactive: false` SHALL clear `inactiveAt`. When the job status is still public, it SHALL set `publishedAt` to now. When the job status is hidden, it SHALL set `restoredAt` and SHALL NOT change `publishedAt`.

Public reads, saved jobs, For you, alerts, team hiring counts, and the crawl index SHALL exclude `inactiveAt` not null. The crawler ingest SHALL NOT write `inactiveAt` or `restoredAt`.

The private list SHALL include inactive enriched rows, and enriched rows brought back after the crawler closed them, for that team's leads and team admins and for a Directory Admin.

#### Scenario: Bring back a closed role

- **GIVEN** an enriched role with `inactiveAt` set and a hidden status
- **WHEN** a team lead brings it back
- **THEN** `inactiveAt` is cleared, `publishedAt` is unchanged, and the private list shows Closed
