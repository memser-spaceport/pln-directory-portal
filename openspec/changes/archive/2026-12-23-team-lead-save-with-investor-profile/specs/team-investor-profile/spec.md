# team-investor-profile Specification

## Purpose

Who writes a team's investor profile on team create and team edit, and how a team lead still saves the rest of the team.

## Requirements

### Requirement: Team edit writes the investor profile only for a permitted caller

`PUT /v1/teams/:uid` SHALL write `investorProfile` only when the signed-in caller is a Directory Admin or has the `member.investor.manage` permission. When anyone else sends the field, the system SHALL ignore it without an error and SHALL save the rest of the request. The stored investor profile SHALL stay as it was.

#### Scenario: A team lead saves the team with the stored investor profile

- **GIVEN** a team with an investor profile and a lead who is not a Directory Admin and has no `member.investor.manage`
- **WHEN** the lead saves the team and the request includes that investor profile
- **THEN** the other fields are saved and the investor profile stays as it was

#### Scenario: A team lead tries to change the investor profile on team edit

- **GIVEN** a team with an investor profile and a lead who is not a Directory Admin and has no `member.investor.manage`
- **WHEN** the lead saves the team with a different `investorProfile`
- **THEN** the other fields are saved and the investor profile stays as it was

#### Scenario: A Directory Admin edits the investor profile

- **WHEN** a Directory Admin saves a team with `investorProfile`
- **THEN** the team has that investor profile

#### Scenario: A lead with investor-manage edits the investor profile

- **WHEN** a team lead with `member.investor.manage` saves a team with `investorProfile`
- **THEN** the team has that investor profile

### Requirement: Team create still refuses an investor profile without permission

`POST /v1/participants-request` (team create) SHALL refuse `investorProfile` from a caller who is not a Directory Admin and has no `member.investor.manage`. The system SHALL answer 403 and SHALL NOT create the team.

#### Scenario: A member creates a team with an investor profile

- **WHEN** a member who is not a Directory Admin and has no `member.investor.manage` creates a team with `investorProfile`
- **THEN** the request is refused with 403
