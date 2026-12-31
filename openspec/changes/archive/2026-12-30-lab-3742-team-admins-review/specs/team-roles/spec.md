## MODIFIED Requirements

### Requirement: TR-3. Who gives and takes away a role

A Team Lead of that team or a Directory Admin SHALL give and take away Team Admin and Team Lead. A Team Admin SHALL be allowed one of these changes: to make an ordinary member, or a new person they add, a Team Admin. They SHALL NOT make anyone a Team Lead, SHALL NOT change or remove a Team Lead or another Team Admin, those they made included, and SHALL NOT change their own mark or their own row by a team save.

When a Team Admin gives the role, they and the member SHALL both be approved (`APPROVED` or `VERIFIED`) and not deleted, as for a request, else 403 with `Only an approved team admin can make a member a team admin, and only an approved member`. When the member is a Team Admin already, the save SHALL be 409 with the text for an old page (below). The rule for a Team Lead and a Directory Admin is different: their save SHALL NOT ask for the approval of anyone, and an edit that gives a role the member has SHALL pass.

The stored row decides, not the marks in the request. The rule SHALL be the same for `PUT /v1/teams/:uid`, the MCP tool `update_team_roster` and the LabOS agent. A refused change SHALL be 403 with `Only a team lead or a directory admin can change roles`, and nothing of that save SHALL be stored, the other fields of the team included.

A row in `teamMemberRoles` with no `status` SHALL change nothing. A request with no `teamAdmin` SHALL keep the stored mark, unless it makes the member a lead. A request that names a member twice, or gives one member both marks, SHALL be 400. An edit of someone who is no longer on the team, or an add of someone who already is, SHALL be 409 with `The team's members have changed. Reload the page and try again.`, and nothing SHALL be stored. Removing someone who is already gone SHALL pass.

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
