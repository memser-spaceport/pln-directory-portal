## ADDED Requirements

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
