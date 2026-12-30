## MODIFIED Requirements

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

### Requirement: TR-3. Who gives and takes away a role

Only a Team Lead of that team or a Directory Admin SHALL give or take away Team Admin and Team Lead. A Team Admin SHALL NOT change or remove a Team Lead or another Team Admin, and SHALL NOT change their own mark or their own row by a team save. The stored row decides, not the marks in the request. The rule SHALL be the same for `PUT /v1/teams/:uid`, the MCP tool `update_team_roster` and the LabOS agent. A refused change SHALL be 403 with `Only a team lead or a directory admin can change roles`, and nothing of that save SHALL be stored, the other fields of the team included.

A row in `teamMemberRoles` with no `status` SHALL change nothing. A request with no `teamAdmin` SHALL keep the stored mark, unless it makes the member a lead. A request that names a member twice, or gives one member both marks, SHALL be 400. An edit of someone who is no longer on the team, or an add of someone who already is, SHALL be 409 with `The team's members have changed. Reload the page and try again.`, and nothing SHALL be stored. Removing someone who is already gone SHALL pass.

Someone whose role on the team has ended is not on the team. A Team Lead or a Directory Admin MAY add them again: the stored row SHALL lose its `endDate` and SHALL get the marks of the request, not its old ones. The same add by a Team Admin SHALL be 409, or 403 when the stored row has a mark. An edit on `PUT /v1/teams/:uid` SHALL NOT bring anyone back. The `update` of `update_team_roster` adds a member who is not on the team, so it follows the rule of an add.

Role changes on one team SHALL be checked and stored one after another (a lock on the team row), so that a role taken away does not pass a check that ran before it.

A member MAY leave a team, or change their own title, from their own profile, whatever their role. That save SHALL NOT change a mark.

#### Scenario: A Team Admin makes someone a lead

- **GIVEN** a Team Admin of team T
- **WHEN** they save T with a new description and with a member, or themselves, as `teamLead: true` or `teamAdmin: true`
- **THEN** the response is 403
- **AND** the description and the roles are as before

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
