# team-roles Specification

## Purpose

What a member's role on a team lets them do, who may give a role, and what a Team Admin may not open. A member of a team is an ordinary member, a Team Admin or a Team Lead. A Directory Admin is not a role on a team and is not bound by these rules.

## Requirements

### Requirement: TR-1. A role on a team has at most one mark

`TeamMemberRole` SHALL hold two marks, `teamLead` and `teamAdmin`, and SHALL NOT hold both on one row (the database checks this). A row with neither is an ordinary member. A role SHALL count only while the member is on the team: a row with an `endDate` that has passed gives no rights and no messages, whatever its marks. A role that ends later counts. Every write that raises an existing row to Team Lead SHALL clear `teamAdmin`. Existing rows SHALL start with `teamAdmin` false. Team and member responses SHALL give `teamAdmin` next to `teamLead`. The user info SHALL list the teams a member administers in `adminTeams`, and SHALL NOT list them in `leadingTeams`.

#### Scenario: A lead makes a member a Team Admin

- **GIVEN** a lead and an ordinary member of team T
- **WHEN** the lead saves T with that member as `teamAdmin: true`
- **THEN** the member can edit T
- **AND** T is in their `adminTeams` and not in their `leadingTeams`

#### Scenario: A Team Admin becomes a lead

- **WHEN** a lead saves a Team Admin with `teamLead: true`, also from a client that does not know `teamAdmin`
- **THEN** the row has `teamLead` true and `teamAdmin` false

#### Scenario: The role of a lead has ended

- **GIVEN** a lead of team T whose `endDate` has passed
- **WHEN** they sign in, save T, or open its applicants
- **THEN** T is not in their `leadingTeams` and the answers are the refusals of someone who is not on the team
- **AND** they get no email about applications to T and no notice about comments on its guides

### Requirement: TR-2. What a Team Admin may do

A Team Admin SHALL be allowed to do the following on their team, as a Team Lead is: edit the team (the page, the MCP tools, the LabOS agent, the fund profile, the enrichment review, and opening the page of an `L0` team), add, edit and remove ordinary members, set who goes to an event, and edit, hide and restore job listings. The list of rights SHALL be kept in one place (`apps/web-api/src/team-roles/team-rights.ts`). An admin of one team SHALL have no rights on another.

A save by a Team Admin SHALL leave `status`, `tier`, `priority`, `plnFriend` and `airtableRecId` as they are.

#### Scenario: A Team Admin edits the team

- **WHEN** a Team Admin saves the description of their team
- **THEN** it is stored

#### Scenario: An admin of another team

- **WHEN** a Team Admin of team U saves team T
- **THEN** the response is 403 and nothing is stored

### Requirement: TR-3. Who gives and takes away a role

A Team Lead of that team or a Directory Admin SHALL give and take away Team Admin and Team Lead. A Team Admin SHALL be allowed one of these changes: to make an ordinary member, or a new person they add, a Team Admin. They SHALL NOT make anyone a Team Lead, SHALL NOT change or remove a Team Lead or another Team Admin, those they made included, and SHALL NOT change their own mark or their own row by a team save.

When a Team Admin gives the role, they and the member SHALL both be approved (`APPROVED` or `VERIFIED`) and not deleted, as for a request, else 403 with `Only an approved team admin can make a member a team admin, and only an approved member`. When the member is a Team Admin already, the save SHALL be 409 with the text for an old page (below). The rule for a Team Lead and a Directory Admin is different: their save SHALL NOT ask for the approval of anyone, and an edit that gives a role the member has SHALL pass.

The stored row decides, not the marks in the request. The rule SHALL be the same for `PUT /v1/teams/:uid`, the MCP tool `update_team_roster` and the LabOS agent. A refused change SHALL be 403 with `Only a team lead or a directory admin can change roles`, and nothing of that save SHALL be stored, the other fields of the team included.

A row in `teamMemberRoles` with no `status` SHALL change nothing. A request with no `teamAdmin` SHALL keep the stored mark, unless it makes the member a lead. A request that names a member twice, or gives one member both marks, SHALL be 400. An edit of someone who is no longer on the team, or an add of someone who already is, SHALL be 409 with `The team's members have changed. Reload the page and try again.`, and nothing SHALL be stored. This SHALL hold when the member leaves while the save is being written, not only when they were already gone when it began: the write SHALL be 409, never a 500, and nothing SHALL be stored. Removing someone who is already gone SHALL pass.

Someone whose role on the team has ended is not on the team. A Team Lead or a Directory Admin MAY add them again: the stored row SHALL lose its `endDate` and SHALL get the marks of the request, not its old ones. The same add by a Team Admin SHALL be 409, or 403 when the stored row has a mark. An edit on `PUT /v1/teams/:uid` SHALL NOT bring anyone back. The `update` of `update_team_roster` adds a member who is not on the team, so it follows the rule of an add.

Role changes on one team SHALL be checked and stored one after another (a lock on the team row), so that a role taken away does not pass a check that ran before it.

A member MAY leave a team, or change their own title, from their own profile, whatever their role. That save SHALL NOT change a mark.

#### Scenario: A Team Admin makes someone a lead

- **GIVEN** a Team Admin of team T
- **WHEN** they save T with a new description and with a member, or themselves, as `teamLead: true`
- **THEN** the response is 403
- **AND** the description and the roles are as before

#### Scenario: A Team Admin makes a Team Admin

- **GIVEN** a Team Admin of team T and an ordinary member of T
- **WHEN** the Team Admin saves T with that member, or with a new person, as `teamAdmin: true`
- **THEN** that person is a Team Admin of T
- **AND** when the same Team Admin then takes the mark away, the response is 403

#### Scenario: A member who is not approved

- **GIVEN** a member of team T whose approval is `PENDING`
- **WHEN** a Team Admin of T saves them as `teamAdmin: true`
- **THEN** the response is 403 and nothing is stored
- **AND** a lead who sends the same save makes them a Team Admin

#### Scenario: Two Team Admins give the same role

- **WHEN** two Team Admins of T save the same member as `teamAdmin: true` at the same time
- **THEN** the member is a Team Admin, and the second save is 409

#### Scenario: The form sends every row

- **WHEN** a Team Admin saves T with one changed row, and the rows of the leads and the other Team Admins with no `status`
- **THEN** only the changed row is checked and stored

#### Scenario: A Team Admin removes a lead

- **WHEN** a Team Admin sends a lead's row with `status: "Delete"` and `teamLead: false`
- **THEN** the response is 403 and the lead stays

#### Scenario: A Team Admin adds a member

- **WHEN** a Team Admin saves T with a new member and no marks
- **THEN** the member is on the team as an ordinary member

#### Scenario: A client that sends only the lead mark

- **GIVEN** a team with a Team Admin
- **WHEN** a lead saves the team from a client that sends `teamLead` and no `teamAdmin`, with a new title for that Team Admin
- **THEN** the title is stored and the member stays a Team Admin

#### Scenario: The form is out of date

- **GIVEN** a member who left team T after the lead opened the form
- **WHEN** the lead saves T with a new title for that member and a new description
- **THEN** the response is 409 and the description is as before

#### Scenario: The member leaves while the save is being written

- **GIVEN** a member of team T whose roster the lead's save has already read
- **WHEN** the member removes themselves from T before the save writes their row, and the save then tries to write it
- **THEN** the response is 409, not a 500, and nothing is stored

#### Scenario: A lead of another team

- **WHEN** a lead of team U changes a role on team T
- **THEN** the response is 403 and nothing is stored

#### Scenario: Someone comes back

- **GIVEN** a former lead of team T whose role has ended
- **WHEN** a lead adds them to T with a title and no mark
- **THEN** they are an ordinary member of T with that title and no `endDate`

#### Scenario: Someone whose role has ended gets a mark

- **GIVEN** a member of team T whose role has ended
- **WHEN** a lead or a Directory Admin edits their row on T with `teamLead: true` or `teamAdmin: true`, or they are made a lead as a demo day founder or by an investor upload
- **THEN** the `endDate` is cleared and they have the rights of that role
- **AND** an edit with no mark leaves the `endDate` as it is

#### Scenario: A lead whose role ends later

- **WHEN** a member with an `endDate` to come is made a lead
- **THEN** they are a lead until that `endDate`

### Requirement: TR-4. What stays closed to a Team Admin

A Team Admin SHALL be answered as an ordinary member by everything that opens with the lead mark: the applicants of the team and their CVs, the suggested candidates, the Candidates page and its reach-out, and deleting a project. A Team Admin SHALL get no email that goes to team leads.

#### Scenario: Applicants

- **WHEN** a Team Admin asks for the applicants of their team
- **THEN** the answer is the refusal an ordinary member gets

### Requirement: TR-5. Where applications are sent

`jobReferEmail` and `jobReferCcEmails` receive the applications to the team's roles, so only a Team Lead or a Directory Admin SHALL change them. A Team Admin's save that has another value SHALL be 403 with `Only a team lead or a directory admin can change where job applications go`, and nothing SHALL be stored. A save that sends the stored value back, or leaves the fields out, SHALL pass. Null, an empty string and a missing value are the same value; letter case, outer spaces and the order of the list do not matter.

The two fields SHALL be in a response only for a signed-in member, the back office or a route behind the internal token (`/v1/internals`). For a signed-out visitor they SHALL be left out wherever a team is in a response, also in one from the cache; an empty value MAY stay. The key SHALL be left out and not set to null, so that a page read signed out does not clear the address when it sends the team back. The job board's `jobReferEmail` SHALL be null for a signed-out visitor, because its contract needs the key, and `inAppApplyAvailable` SHALL NOT change. A list SHALL NOT be filtered, ordered or made distinct by the two fields.

#### Scenario: A signed-out visitor reads a team

- **GIVEN** a team with a `jobReferEmail`
- **WHEN** `GET /v1/teams/<uid>` is called without a user token
- **THEN** the response has the team and no `jobReferEmail`
- **AND** a signed-in member gets it

#### Scenario: An internal service reads a team

- **WHEN** `GET /v1/internals/teams/<uid>` is called with the internal token
- **THEN** the response has `jobReferEmail` and `jobReferCcEmails`
- **AND** the same token on a public route changes nothing there

#### Scenario: A Team Admin sends the form back

- **GIVEN** a team with a `jobReferEmail`
- **WHEN** a Team Admin saves the whole form with that address unchanged and a new description
- **THEN** the description is stored and the address stays

#### Scenario: A Team Admin changes the address

- **WHEN** a Team Admin saves another `jobReferEmail`
- **THEN** the response is 403 and nothing is stored

### Requirement: TR-6. One function makes a member a Team Admin

`TeamRolesService.makeTeamAdmin` SHALL make a current member of the team a Team Admin inside the caller's transaction, by the same rule of who may give a role. It SHALL answer `already-admin` or `already-lead` and write nothing for a member who has a mark, and SHALL be 409 for someone who is not a current member.

#### Scenario: Asked twice

- **WHEN** a lead makes the same member a Team Admin twice
- **THEN** the second call answers `already-admin` and writes nothing

### Requirement: TR-7. Fields that only a Directory Admin sets

`status`, `tier`, `priority`, `plnFriend` and `airtableRecId` SHALL change only with a Directory Admin's save on `PUT /v1/teams/:uid`. The save of a Team Lead or a Team Admin that has them SHALL pass, SHALL store its other fields and SHALL leave these as they are, because the team page sends `status` and `priority` back with every section. A team that anyone else creates on `POST /v1/participants-request` SHALL get the default of each field.

#### Scenario: A lead saves a section of the team page

- **GIVEN** a team with priority 3
- **WHEN** its lead saves a new description with `priority: 1`
- **THEN** the description is stored and the priority stays 3

#### Scenario: A Directory Admin

- **WHEN** a Directory Admin saves the team with `status: "INACTIVE"`
- **THEN** the team is inactive

#### Scenario: A member creates a team

- **WHEN** a member who is not a Directory Admin creates a team with `plnFriend: true`
- **THEN** the team is created without the mark

### Requirement: TR-8. A team save has the team type

`PUT /v1/teams/:uid` SHALL be 400 with `participantType must be TEAM` for any other `participantType`, and nothing SHALL be stored.

#### Scenario: Another type

- **WHEN** a lead saves a team with `participantType: "MEMBER"`
- **THEN** the response is 400 and the team stays as it was
