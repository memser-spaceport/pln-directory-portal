## ADDED Requirements

### Requirement: TR-7. Fields that only a Directory Admin sets

`status`, `tier`, `priority`, `plnFriend` and `airtableRecId` SHALL change only with a Directory Admin's save on `PUT /v1/teams/:uid`. The save of a Team Lead or a Team Admin that has them SHALL pass, SHALL store its other fields and SHALL leave these as they are, because the team page sends `status` and `priority` back with every section.

#### Scenario: A lead saves a section of the team page

- **GIVEN** a team with priority 3
- **WHEN** its lead saves a new description with `priority: 1`
- **THEN** the description is stored and the priority stays 3

#### Scenario: A Directory Admin

- **WHEN** a Directory Admin saves the team with `status: "INACTIVE"`
- **THEN** the team is inactive
