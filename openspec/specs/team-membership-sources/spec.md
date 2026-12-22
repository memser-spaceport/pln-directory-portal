# team-membership-sources Specification

## Purpose

Who sets a team's membership sources when a team is created or edited (LAB-3771).

## Requirements

### Requirement: Only people who see the field set membership sources

`POST /v1/participants-request` (team create) and `PUT /v1/teams/:uid` (team edit) SHALL take `membershipSources` only from a Directory Admin or a member with the `team.priority.read` permission. When anyone else sends the field, the system SHALL ignore it without an error and SHALL save the rest of the request.

#### Scenario: A lead who does not see the field saves the team

- **GIVEN** a team with a membership source and a lead who is not a Directory Admin and has no `team.priority.read`
- **WHEN** the lead saves the team with an empty `membershipSources` list or with other sources
- **THEN** the other fields are saved and the membership sources stay as they were

#### Scenario: A member without the permission creates a team

- **WHEN** a member who is not a Directory Admin and has no `team.priority.read` creates a team with `membershipSources`
- **THEN** the team is created with the other fields and has no membership sources

#### Scenario: A member with the permission creates a team

- **WHEN** a Directory Admin or a member with `team.priority.read` creates a team with `membershipSources`
- **THEN** the team has those membership sources

### Requirement: The permission comes from the signed-in member

The system SHALL read the Directory Admin status and the `team.priority.read` permission from the member record of the signed-in caller. It SHALL NOT read them from the request body. A caller with no known member SHALL count as a person without the permission.

#### Scenario: A request claims the permission

- **GIVEN** a signed-in member without `team.priority.read`
- **WHEN** the request body names a Directory Admin's email or lists `team.priority.read`
- **THEN** the system ignores `membershipSources`

### Requirement: An edit changes membership sources only when it sends a list

When a person who may set membership sources edits a team, a list SHALL replace the stored sources and an empty list SHALL remove them all. A request without a list (the field is absent or null) SHALL keep the stored sources.

#### Scenario: A list replaces the sources

- **WHEN** a Directory Admin or a member with `team.priority.read` saves the team with a list of sources
- **THEN** the team has exactly those sources

#### Scenario: An empty list removes the sources

- **WHEN** a Directory Admin or a member with `team.priority.read` saves the team with an empty list
- **THEN** the team has no membership sources

#### Scenario: A form without the field

- **WHEN** a Directory Admin or a member with `team.priority.read` saves the team without `membershipSources`
- **THEN** the other fields are saved and the membership sources stay as they were

### Requirement: The MCP membership sources tool is for Directory Admins

`update_team_membership_sources` SHALL refuse a caller without the Directory Admin permission and SHALL change nothing.

#### Scenario: A lead calls the tool

- **WHEN** a lead who is not a Directory Admin calls `update_team_membership_sources`
- **THEN** the call is refused and the team's membership sources stay as they were
