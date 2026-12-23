# team-focus-areas Specification

## Purpose

How creating a team (LAB-3771) and editing a team (LAB-3770) set the team's focus areas.

## Requirements

### Requirement: A team edit changes focus areas only when it sends a list

`PUT /v1/teams/:uid` SHALL read the focus areas from `focusAreas` in `newData`. A list SHALL replace the stored focus areas, and an empty list SHALL remove them all. A request without a list (the field is absent, null, or not an array) SHALL keep the stored focus areas and SHALL save the rest of the request. The rule SHALL be the same for a team lead and a Directory Admin.

#### Scenario: A form that does not send focus areas

- **GIVEN** a team with focus areas
- **WHEN** a team lead or a Directory Admin saves a form whose request has no `focusAreas`
- **THEN** the other fields are saved and the focus areas stay as they were

#### Scenario: Another set of focus areas

- **GIVEN** a team with focus areas
- **WHEN** the team is saved with a list of other focus areas
- **THEN** the team has exactly the focus areas in the list

#### Scenario: All focus areas removed

- **GIVEN** a team with focus areas
- **WHEN** the team is saved with an empty `focusAreas` list
- **THEN** the team has no focus areas

### Requirement: Focus areas chosen for a new team are saved

`POST /v1/participants-request` SHALL save the focus areas of a new team from a list in `focusAreas` in `newData`, or from `teamFocusAreas` when `focusAreas` is absent or null. Each area SHALL be saved with its ancestors, as an edit does. A request without a list SHALL create the team without focus areas.

#### Scenario: A create request sends focus areas

- **WHEN** a team is created with a focus area list in `focusAreas`, or in `teamFocusAreas` with `focusAreas` absent
- **THEN** the team has those focus areas

The add-team form does not offer the field today.

#### Scenario: A new team without focus areas

- **WHEN** a member creates a team with an empty list or without the field
- **THEN** the team is created and has no focus areas
