## RENAMED Requirements

- FROM: `### Requirement: Team leads only`
- TO: `### Requirement: Team leads and team admins only`

## MODIFIED Requirements

### Requirement: Team leads and team admins only

A member who is not a lead or a team admin of the team, and is not a directory admin, SHALL get no `update_team` proposal. The model SHALL get a text that says the member cannot change the team.

#### Scenario: Not a lead

- **GIVEN** a member who is not a lead or a team admin of team T
- **WHEN** the model calls `update_team` for team T
- **THEN** no proposal is made
- **AND** the model gets the text "cannot change the team"

### Requirement: C2 confirm

`POST /v1/labos-agent/actions/confirm` SHALL take `{ proposalId, decision }` with `decision` `confirm` or `cancel`. It SHALL use the same guard and pilot gate as the chat. Cancel SHALL close the proposal and write nothing. Confirm SHALL check the member's current permissions, the admin MCP caps and the team role (lead or team admin) again, before it closes the proposal, then run the real MCP tool once with the stored arguments. A failed recheck SHALL leave the proposal open and SHALL NOT run the tool. Closing SHALL use one atomic cache delete, so two confirms run the tool once. The response SHALL be `{ proposalId, status, tool, summary, result }` with `status` `done` or `cancelled`.

#### Scenario: Confirm twice

- **GIVEN** an open proposal
- **WHEN** the member confirms it two times at once
- **THEN** one response is `status: "done"` with the tool result
- **AND** the other response is HTTP 409 `PROPOSAL_CLOSED`
- **AND** the tool runs one time

#### Scenario: Cancel and confirm at once

- **GIVEN** an open proposal
- **WHEN** the member sends cancel and confirm at the same time
- **THEN** exactly one request wins
- **AND** the tool runs at most one time
- **AND** the other request gets HTTP 409 `PROPOSAL_CLOSED` with the `status` of the winner

### Requirement: C2 errors

C2 SHALL return HTTP 400 `VALIDATION_ERROR` for a bad body, 403 `AGENT_NOT_ENABLED` outside the gate, 403 `ACTION_NOT_ALLOWED` when the member cannot do the action now, 404 `PROPOSAL_NOT_FOUND` for an unknown id or another member's proposal, 409 `PROPOSAL_CLOSED` for a confirmed, cancelled or failed proposal, 410 `PROPOSAL_EXPIRED` after 15 minutes, and 422 `ACTION_FAILED` with `message` when the tool refuses the values. The cache SHALL keep the proposal record for 24 hours, so 409 and 410 are different from 404. The 409 body SHALL have `status`: the stored status `done`, `cancelled` or `failed`, or `pending` when another request closed the proposal and its write has not finished.

#### Scenario: No longer a lead

- **GIVEN** an open `update_team` proposal
- **AND** the member is no longer a lead or a team admin of the team
- **WHEN** the member confirms it
- **THEN** the response is HTTP 403 `ACTION_NOT_ALLOWED`
- **AND** the team is not changed
- **AND** the tool does not run and the proposal stays open

#### Scenario: Retry after a lost response

- **GIVEN** a proposal that C2 already confirmed
- **WHEN** the client sends confirm again
- **THEN** the response is HTTP 409 `PROPOSAL_CLOSED` with `status: "done"`

### Requirement: Page context for member, team, job and profile pages

When `context.page` is `member`, `team` or `job` with a `jobUid`, the system SHALL look up the page before the stream starts, after the pilot gate. A member outside the gate SHALL get HTTP 403 `AGENT_NOT_ENABLED` and no lookup SHALL run. The `member` page SHALL use a member with no `deletedAt` who is directory-visible (`directoryVisibleMemberWhere()` in `apps/web-api/src/members/member-visibility.ts`: approved, or `member.profile.visible` and not REJECTED); else HTTP 404 `MEMBER_NOT_FOUND`. The `team` page SHALL use the rule of `GET /v1/teams/:uid` (`TeamsService.assertTeamVisibleToViewer`); every case that hides the page (unknown, `INACTIVE` for a member who is not a directory admin, L0 for a member who is not a lead, a team admin or a directory admin) SHALL get HTTP 404 `TEAM_NOT_FOUND`, also where the GET gives 403. The `job` page SHALL use the rule of `GET /v1/job-openings/:uid` (`JobOpeningsQueryService.getJobOpening`); an unknown job, a hidden status or a job with no team SHALL get HTTP 404 `JOB_NOT_FOUND`. A job of an `INACTIVE` team SHALL show, as on the GET. `job` with no `jobUid` (the job board), `profile` and `events` SHALL make no lookup. A `member` page with the session member's own uid SHALL be the `profile` page. The 404 body SHALL be `{ statusCode, code, message }`, and no model call SHALL run.

#### Scenario: Deleted member page

- **GIVEN** a `memberUid` of a member with `deletedAt` set
- **WHEN** the member asks on that page
- **THEN** the response is HTTP 404 with code `MEMBER_NOT_FOUND`
- **AND** no stream starts

#### Scenario: Member page of a member who is not directory-visible

- **GIVEN** a `memberUid` of a member who is not approved and does not have `member.profile.visible`
- **WHEN** the member asks on that page
- **THEN** the response is HTTP 404 with code `MEMBER_NOT_FOUND`
- **AND** no stream starts

#### Scenario: L0 team for a member who is not a lead

- **GIVEN** a team with access level L0 and a member who is not its lead, its team admin or a directory admin
- **WHEN** the member asks on the team page
- **THEN** the response is HTTP 404 with code `TEAM_NOT_FOUND`, not 403

#### Scenario: Hidden job

- **GIVEN** a job with status `STALE`, or a job with no team
- **WHEN** the member asks on the job page
- **THEN** the response is HTTP 404 with code `JOB_NOT_FOUND`

#### Scenario: Own member page

- **GIVEN** a `member` page with the session member's own uid
- **WHEN** the member asks
- **THEN** the turn gets the `profile` context and no lookup runs
