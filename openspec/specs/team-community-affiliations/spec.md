# team-community-affiliations Specification

## Purpose

Who sets a team's community affiliations. An affiliation such as PL Portfolio is a status that Protocol Labs gives a team.

## Requirements

### Requirement: Only Directory Admins set community affiliations

A team's community affiliations SHALL be set or changed only by a Directory Admin. Every way to create or edit a team SHALL follow this rule. The system SHALL decide whether the caller is a Directory Admin from the signed-in member only, never from an email or flag in the request. A caller with no known member SHALL count as not an admin.

When anyone else sends `communityAffiliations`, the system SHALL ignore the field without an error and SHALL save the rest of the request.

When a Directory Admin edits a team, a list in `communityAffiliations` SHALL replace the stored affiliations, and an empty list SHALL remove them all. A request without a list (the field is absent or null) SHALL keep the stored affiliations.

#### Scenario: A member creates a team

- **GIVEN** an approved member who is not a Directory Admin
- **WHEN** the member creates a team with `communityAffiliations` in the request
- **THEN** the team is created with the other fields and has no community affiliations

#### Scenario: A team lead edits a team

- **GIVEN** a team with a community affiliation and a lead who is not a Directory Admin
- **WHEN** the lead saves the team with other affiliations, an empty list, or without the field
- **THEN** the other fields are saved and the community affiliations stay as they were

#### Scenario: A Directory Admin edits a team

- **WHEN** a Directory Admin saves a team with a list of community affiliations
- **THEN** the team has exactly those affiliations

#### Scenario: A Directory Admin saves a form without the field

- **GIVEN** a team with a community affiliation
- **WHEN** a Directory Admin saves the team and the request has no `communityAffiliations`
- **THEN** the other fields are saved and the community affiliations stay as they were

#### Scenario: A Directory Admin removes all affiliations

- **GIVEN** a team with a community affiliation
- **WHEN** a Directory Admin saves the team with an empty `communityAffiliations` list
- **THEN** the team has no community affiliations

### Requirement: The MCP communities tool is for Directory Admins

`update_team_communities` SHALL refuse a caller without the Directory Admin permission and SHALL change nothing.

#### Scenario: A team lead calls the tool

- **WHEN** a lead who is not a Directory Admin calls `update_team_communities` for their team
- **THEN** the call is refused and the team's affiliations stay as they were

### Requirement: Member profile edits save the record's own columns

An edit of a member's project contributions or experience SHALL save only that record's own columns.

#### Scenario: A contribution edit

- **WHEN** a member saves a contribution
- **THEN** the contribution's own fields are saved and nothing else changes
