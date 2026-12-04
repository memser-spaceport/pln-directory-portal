# Spec Delta

## MODIFIED Requirements

### Requirement: Deleted teams are hidden

The system SHALL answer `GET /v1/teams/:uid` (and the other team reads that share its rule) with 404 when the team's status is `INACTIVE`, unless the caller is a directory admin. A team is `INACTIVE` when an admin deleted it or confirmed its closure. The team lists, `GET /v1/search`, `GET /v1/search/autocomplete`, the Teams section of a member profile and the AI Search teams tool SHALL NOT contain an `INACTIVE` team.

#### Scenario: A member opens a deleted team

- **GIVEN** a team with status `INACTIVE`
- **WHEN** a signed-in member who is not a directory admin calls `GET /v1/teams/<uid>`
- **THEN** the response is 404

#### Scenario: An admin opens a deleted team

- **GIVEN** a team with status `INACTIVE`
- **WHEN** a directory admin calls `GET /v1/teams/<uid>`
- **THEN** the team is returned

#### Scenario: Search leaves out a deleted team

- **GIVEN** the search index still holds a team with status `INACTIVE`
- **WHEN** any caller searches for its name
- **THEN** the team is not in `teams` or `top`

#### Scenario: A member profile leaves out a deleted team

- **GIVEN** a member with a role in a team with status `INACTIVE`
- **WHEN** `GET /v1/members/<uid>` is called
- **THEN** `teamMemberRoles` does not contain that team

#### Scenario: An admin opens a team whose closure was confirmed

- **GIVEN** a team whose closure a directory admin confirmed
- **WHEN** a directory admin calls `GET /v1/teams/<uid>`
- **THEN** the team is returned with status `INACTIVE`

#### Scenario: AI Search leaves out an inactive team

- **GIVEN** a team with status `INACTIVE` whose name matches the question
- **WHEN** AI Search looks up teams for any caller
- **THEN** the team is not in the teams tool result
