# candidate-pool Specification

## Purpose

A current lead of a live PL Portfolio team who is not a Job Aspirant, a member with the admin Candidates flag, or a Directory Admin, can browse Job Aspirants on the Job Board. The pool is not the Suggested candidates list and not a role's applicants.

## Requirements

### Requirement: CP-1. Who can open the pool

`GET /v1/candidate-pool/access` SHALL require a signed-in member. It SHALL return `canAccess: true` when the caller is a Directory Admin, has a role that opens the pool, or has the admin Candidates flag. Everyone else SHALL receive `canAccess: false`. This route SHALL NOT return 403. `GET /v1/candidate-pool` and the reach-out (CP-3) SHALL return 403 when `canAccess` would be false. A direct call without a session SHALL return 401.

A member opens the pool by a role when they are approved, not deleted, not a service account, have no `Rejected` access level and are not a Job Aspirant (CP-9), and have a role that opens it. The same member rule SHALL apply to the admin Candidates flag (`Member.canViewCandidates`).

A role opens the pool when it is current (`endDate` null or not yet passed), on a team that is not deleted (status not `INACTIVE`) and whose community affiliation is `PL Portfolio`, and has the team lead mark (`teamLead` true). A founder or recruiting title SHALL NOT open the pool. The role rule SHALL be one function (`candidatesRoleWhere`). The launch announcement SHALL use that role rule or the admin Candidates flag.

A Directory Admin SHALL keep access with no such role and with no flag, and also when they are a Job Aspirant.

The flag SHALL default to false. Only a Directory Admin SHALL set or clear it, on `PATCH /v1/admin/members/:uid`. A demo-day admin SHALL NOT change it. A member with the flag who meets the member rule SHALL get the launch email and the launch modal (CP-5).

#### Scenario: A portfolio team lead

- **GIVEN** a current team lead of a PL Portfolio team
- **WHEN** the lead calls `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is true and `leadTeams` includes that team

#### Scenario: A founder or a recruiter without the lead mark

- **GIVEN** approved members titled "Co-Founder" and "HIRING manager" on a live PL Portfolio team, with no lead mark and with the Candidates flag off
- **WHEN** they call `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is false

#### Scenario: A title that is not enough

- **GIVEN** members with a founder or recruiting title only: a Job Aspirant, a pending member, one on a deleted PL Portfolio team, one on a team outside the Portfolio and one whose role has ended
- **WHEN** they call `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is false for each

#### Scenario: The admin Candidates flag

- **GIVEN** an approved member with `canViewCandidates` true, no lead mark, and who is not a Job Aspirant
- **WHEN** they call `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is true and `leadTeams` is empty

#### Scenario: The flag is not enough

- **GIVEN** members with `canViewCandidates` true: a Job Aspirant, a pending member, a deleted member, a service account, and one whose access level is `Rejected`
- **WHEN** they call `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is false for each

#### Scenario: A lead mark that is not enough

- **GIVEN** members with the lead mark: a Job Aspirant on a live PL Portfolio team (also with the title "Founder" on another), a pending member, and one whose only PL Portfolio team is deleted
- **WHEN** they call `GET /v1/candidate-pool/access`, the list, the reach-out or the CV of a pool member (CP-4)
- **THEN** `canAccess` is false, and the other three return 403

#### Scenario: A Directory Admin who is a Job Aspirant

- **GIVEN** a Directory Admin with the Job Aspirant policy, with or without the lead mark on a PL Portfolio team
- **WHEN** the admin calls `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is true and `leadTeams` is empty

#### Scenario: A signed-in member with no such role

- **GIVEN** an approved member with no role that opens the pool, with the Candidates flag off, who is not a Directory Admin
- **WHEN** the member calls `GET /v1/candidate-pool`
- **THEN** the API returns 403

#### Scenario: Everyone the announcement goes to

- **GIVEN** any member in the launch audience (CP-5)
- **WHEN** they call `GET /v1/candidate-pool/access`
- **THEN** `canAccess` is true and `leadTeams` includes each team that puts them in the audience

### Requirement: CP-2. Who is in the pool

The list SHALL include a member who has the `job_aspirant` policy, is not deleted, is not `REJECTED`, and whose `jobSearchStatus` is not `NOT_LOOKING`. A null status SHALL be included. The member SHALL be included whether or not they applied to a role. A member without the `job_aspirant` policy SHALL NOT be included.

The default order SHALL put the higher profile completeness first. Completeness SHALL count bio, at least three skills, at least one experience, an uploaded CV, a LinkedIn or GitHub handle, a location, and a title. Ties SHALL break by `createdAt` descending, then `uid` descending. The response SHALL include `completenessScore` for the client sort. The client SHALL NOT render the score.

`leadTeams` SHALL list each team the caller leads that opens the pool (CP-1), each once, with that team's live open roles (`publishedAt` set, `inactiveAt` null, status not hidden). The field keeps its name for the deployed frontend. A Directory Admin or a flagged member with no such lead role SHALL receive an empty `leadTeams`.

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

`POST /v1/candidate-pool/:memberUid/reach-out` SHALL require pool access. The body SHALL be `{ message }` with 1 to 1000 characters after trim. The target SHALL be a member who would appear in the pool and who has an email. Otherwise the API SHALL return 404, or 400 when the email is missing. The API SHALL send one email to the candidate with the sender's name ("A LabOS member" when it is blank), role, first team of `leadTeams` when there is one, profile link, and the message. Reply-To SHALL be the sender's email. The email SHALL NOT include the candidate's job-search status.

#### Scenario: A lead writes to an aspirant

- **GIVEN** a portfolio team lead and an eligible aspirant with an email
- **WHEN** the lead sends a message
- **THEN** the API returns `{ sent: true }` and sends one email

### Requirement: CP-4. CV access

`GET /v1/members/:uid/cv-imports/latest` SHALL allow a member who can open the pool by a lead role or by the admin Candidates flag (CP-1) to read the CV when `:uid` is a member who would appear in the pool, and no other member by that rule. Existing rules for the member, a Directory Admin, and a team lead of an applicant SHALL stay: a lead who cannot open the pool still reads the CV of a member who applied to their team's role. Anyone else SHALL receive 403.

#### Scenario: A portfolio lead opens a pool CV

- **GIVEN** a current PL Portfolio team lead and a pool Job Aspirant with a stored CV
- **WHEN** the lead requests that member's latest CV
- **THEN** the API returns the file and a signed URL

#### Scenario: A flagged member opens a pool CV

- **GIVEN** an approved member with `canViewCandidates` true, no lead mark, and a pool Job Aspirant with a stored CV
- **WHEN** the flagged member requests that member's latest CV
- **THEN** the API returns the file and a signed URL

#### Scenario: A role that does not open the pool

- **GIVEN** a Job Aspirant titled "Founder" on a PL Portfolio team, a Job Aspirant who leads one, and a member titled "Recruiter" on a deleted one, none of whom leads a team the person applied to
- **WHEN** they request another pool Job Aspirant's latest CV
- **THEN** the API returns 403

### Requirement: CP-5. The launch announcement audience

The Candidates launch email (LAB-3728) and in-app modal (LAB-3729) SHALL go only to people who are not Job Aspirants (CP-9) and who either have a current role on a selected team that has the team lead mark (`teamLead` true), or have `canViewCandidates` true: a member who is not deleted, not a service account, whose approval is `APPROVED` or `VERIFIED` and whose access level is not `Rejected` (an empty access level is allowed, as for every other activation email). A founder or recruiting title SHALL NOT put a member in the audience. A Directory Admin SHALL get it only with such a role or the flag. The selected teams SHALL be the PL Portfolio teams that are not deleted (status not `INACTIVE`), set in one place. A role on a deleted team SHALL NOT count, in the gate, in the list and in the teams shown for a person. For a lead, the teams shown SHALL be the selected teams they lead. For a flagged member, the teams shown SHALL be their current roles on selected teams. The one gate `CandidatesLaunchAudienceService.includes` SHALL decide it for the modal and for each email, right before it goes, also for a person named in `memberUids` and when the role or the flag was removed after the list was read. A person SHALL count once, whatever the number of their teams and roles: one email and one modal. Reasons that only stop an email (no address, opted out, already sent) SHALL NOT be part of the rule. The dry-run list (`list`) also has the Job Aspirants with a qualifying role or the flag (CP-9).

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
- **THEN** the first three are not in it (`notInAudience` for the named ones, and a team deleted after the list was read is `skipped` with `left-audience`), the last is in it with the live team only, and the first three cannot open the Candidates page (CP-1)

#### Scenario: A founder title without the mark

- **GIVEN** members titled "Co-Founder", "cofounder" and "FOUNDER" on a PL Portfolio team with no lead mark and with the Candidates flag off, one of whom has the mark on a team outside the Portfolio
- **WHEN** the audience is read
- **THEN** none of them is in it

#### Scenario: The Candidates flag

- **GIVEN** an approved member with `canViewCandidates` true, no lead mark, and who is not a Job Aspirant
- **WHEN** the audience is read
- **THEN** the member is in it

#### Scenario: A Directory Admin without a role

- **GIVEN** a Directory Admin with no role on a selected team
- **WHEN** the audience is read
- **THEN** the admin is not in it: no email and no modal, and the Candidates page still opens (CP-1)

#### Scenario: No access level

- **GIVEN** an approved lead whose access level is empty
- **WHEN** the audience is read
- **THEN** the lead is in it

#### Scenario: An opted-out lead

- **GIVEN** a lead of a PL Portfolio team who turned activation emails off
- **WHEN** the audience is read
- **THEN** the lead is in it: no email, but the modal can show

### Requirement: CP-6. A founder or recruiting title is not enough

A role title with "founder" (reason `founder`), or with "recruit", "hiring" or "talent" (reason `recruiter`), anywhere in it and in any case, SHALL NOT qualify a current role on a selected team. The lead mark or the Candidates flag SHALL. Members type their own title, so the run SHALL show for each listed person the teams, the title as typed and the reasons, for an admin to check in a dry run before the real one.

#### Scenario: A recruiting title

- **GIVEN** members of a PL Portfolio team titled "Recruiter", "HIRING MANAGER" and "Head of Talent", and one titled "Engineer", none with the lead mark and none with the Candidates flag
- **WHEN** the dry run lists the audience
- **THEN** none of them is listed

#### Scenario: A flagged recruiter

- **GIVEN** a member titled "Recruiter" on a PL Portfolio team, with no lead mark and with `canViewCandidates` true
- **WHEN** a real run goes for everyone or names them in `memberUids`
- **THEN** they get one email, and `teams` has that team, with the title as typed and the reason `recruiter`

#### Scenario: Founder without the lead mark

- **GIVEN** a member titled "Founder" on a PL Portfolio team, with no lead mark there, the Candidates flag off, and an ended lead role on another PL Portfolio team
- **WHEN** a real run goes for everyone or names them in `memberUids`
- **THEN** they get no email

#### Scenario: Two eligible roles on two teams

- **GIVEN** a member titled "Founder" on one PL Portfolio team and the current lead of another
- **WHEN** the run lists and sends, and they read `GET v1/candidate-pool/announcement`
- **THEN** they are listed once with the led team and get one email, and the modal shows until they close it once

#### Scenario: The mark is removed after the list was read

- **GIVEN** a lead with no founder or recruiting title who is in the list, and an admin removes the mark before their turn
- **WHEN** the real run reaches them
- **THEN** no email is sent to them and they are `skipped` with `left-audience`

#### Scenario: The flag is cleared after the list was read

- **GIVEN** a flagged member with no lead mark who is in the list, and an admin clears the flag before their turn
- **WHEN** the real run reaches them
- **THEN** no email is sent to them and they are `skipped` with `left-audience`

### Requirement: CP-7. The launch email run

`POST v1/service/candidates-launch-email/run` (service auth) SHALL run the launch email for everyone in the audience (`allMembers: true`), or for 1 to 200 given `memberUids`, and report those that are not listed in `notInAudience`. Only `dryRun: false` SHALL send. A real run (`dryRun: false`, also when `ACTIVATION_EMAIL_DRY_RUN` makes it `env-dry-run`) SHALL name its scope with exactly one of `memberUids` or `allMembers: true`, else 400: a `memberUids` that is `undefined` is dropped from the JSON, and the run would go to everyone. A dry run needs neither; `memberUids` together with `allMembers` SHALL get 400. The response SHALL give the mode, `audience` (the listed people who are not `job-aspirant`, so it equals `wouldSend` + `sent` + `failed` + the other skips), `reasons` (how many of the `audience` have each reason, `lead`, `founder` and `recruiter`, on any team; a person with two reasons counts in both), `wouldSend`, `sent`, `skipped` by reason, `failed`, `sendUnconfirmed` (of `failed`) and every listed recipient, skipped ones too, with the reasons per team (`lead`, `founder`, `recruiter`) and no email address. Each recipient SHALL have `variant`, the "why you get this" line of their email (LAB-3738, LAB-3725): `one-team` (their only team has an open role), `several-teams` (more than one team, at least one with an open role) or `no-open-roles`, and null for `job-aspirant` people, who get no email. `variants` SHALL count them over the recipients that are `would-send` or `sent`, so the three numbers add up to `wouldSend` + `sent`; the summary log line has them too, without names. The open roles SHALL be read once per run, for all qualifying teams, before the first email. A bad body or an unknown key SHALL get 400.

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

### Requirement: CP-9. Job Aspirants get no announcement

A member with the Job Aspirant policy SHALL NOT get the launch email or the modal (LAB-3743), also with the team lead mark on a selected team. The gate of CP-5 SHALL apply this for both. A member with no policy assignment SHALL NOT be left out by it. The dry run SHALL list a Job Aspirant who has a qualifying role (lead mark) or the Candidates flag with their reasons, as `skipped` with `job-aspirant`, first in the list and not part of `audience`. Nor SHALL the lead mark, a title, or the Candidates flag open the Candidates page for a Job Aspirant who is not a Directory Admin (CP-1).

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
- **THEN** it is closed to them, unless they are a Directory Admin

### Requirement: CP-10. The AI summary of a candidate

Each item of `GET /v1/candidate-pool` SHALL have `aiSummary`: null, or `source` (`cv` or `profile`), `brief` and `points` (empty for `profile`). It SHALL be null unless `CANDIDATE_AI_SUMMARIES_ENABLED` is on, the member is in `CANDIDATE_AI_SUMMARIES_MEMBER_UIDS` (or it is `all`), the summary is ready, and it was made from the member's present CV or bio. It SHALL NOT be part of `searchText`. No other route, member read, MCP tool or agent SHALL return it.

#### Scenario: The bio changed

- **GIVEN** a candidate whose summary was made from their bio
- **WHEN** the bio is changed and the list is read before a new summary is made
- **THEN** `aiSummary` is null

#### Scenario: Another reader

- **GIVEN** a candidate with a ready summary
- **WHEN** `GET /v1/members/:uid` or `GET /v1/members/:uid/cv-imports/latest` is read
- **THEN** the response has no summary

### Requirement: CP-11. Ask the agent about a candidate

Each item of `GET /v1/candidate-pool` SHALL have `agentAvailable`. It SHALL be true only when `CANDIDATE_AGENT_ENABLED` is on, the candidate is in `CANDIDATE_AGENT_MEMBER_UIDS` (or it is `all`), and the caller has the LabOS agent (`LabosAgentAccessService.isEnabled`). It SHALL be false when the agent access cannot be read, and the list SHALL still answer. The agent checks all of it again on each message (LAB-3783, "Candidate turns" in `labos-agent`).

Each item SHALL also have `agentReadsCv`: true only when the agent's redacted input for the candidate (`buildSummaryInput`) comes from the parsed CV and still has a job or a skill. The list and the agent SHALL give the same answer. The list MAY keep the answer of a candidate until their CV, name or handles change. It SHALL NOT depend on the caller or the switch. `hasCv` SHALL stay true for every uploaded CV, so a client SHALL use `agentReadsCv`, not `hasCv`, to say that the agent read the CV.

#### Scenario: A CV that the agent cannot read yet

- **GIVEN** a candidate whose CV is `PROCESSING` or `FAILED`, or whose parse has no job and no skill, or only links or empty HTML
- **WHEN** a lead lists the pool
- **THEN** `hasCv` is true and `agentReadsCv` is false

#### Scenario: Only the listed candidate

- **GIVEN** the switch is on with the uid of one candidate, and a lead who has the agent
- **WHEN** the lead lists the pool
- **THEN** `agentAvailable` is true for that candidate and false for the others

#### Scenario: A lead without the agent

- **GIVEN** the switch is on for `all` and, on production, a lead without `labos_agent.use`
- **WHEN** the lead lists the pool
- **THEN** `agentAvailable` is false for every candidate
