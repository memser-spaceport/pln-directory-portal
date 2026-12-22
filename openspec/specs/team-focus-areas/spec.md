# team-focus-areas Specification

## Purpose

How an edit of a team changes the team's focus areas (LAB-3770).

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
