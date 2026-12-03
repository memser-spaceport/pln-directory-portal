# admin-list-flags Specification

## Purpose

The fields that member and team lists carry so the frontend can mark, for a directory admin, which listed members are Job Aspirants and which access level each listed team has.

## Requirements

### Requirement: Member lists flag Job Aspirants for admins

`GET /v1/members` and `GET /v1/members-search` SHALL add `isJobAspirant: boolean` to every listed member when the requester is a directory admin. It SHALL be true when the member holds the `job_aspirant` policy. For any other requester, logged in or not, the response SHALL NOT contain `isJobAspirant`.

#### Scenario: Admin lists members

- **GIVEN** two listed members, one holding the `job_aspirant` policy
- **WHEN** a directory admin calls `GET /v1/members-search`
- **THEN** that member has `isJobAspirant: true` and the other has `isJobAspirant: false`

#### Scenario: Non-admin lists members

- **GIVEN** a listed member holding the `job_aspirant` policy
- **WHEN** a logged-in member who is not an admin, or a logged-out visitor, calls `GET /v1/members`
- **THEN** no listed member has an `isJobAspirant` field

### Requirement: Team search returns the access level

`GET /v1/teams-search` SHALL return each team's `accessLevel` (`L1` or null, since the search never lists `L0` teams), as `GET /v1/teams/:uid` already does.

#### Scenario: Teams search

- **GIVEN** an active team with access level `L1`
- **WHEN** `GET /v1/teams-search` is called
- **THEN** that team in the response has `accessLevel: "L1"`
