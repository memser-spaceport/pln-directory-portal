# global-search Specification

## Purpose

The header Search full-text endpoint (`GET /v1/global-search/all`) returns teams, members, projects, events and forum threads. This spec covers what a result carries and the admin-only access fields on team and member results.

## Requirements

### Requirement: Service accounts are not searchable

Global search member results come from the OpenSearch member index. That index SHALL include a member only when `directoryVisibleMemberWhere()` matches, including `isServiceAccount` false. A service account SHALL NOT appear in member results.

#### Scenario: Search matches a service account name

- **GIVEN** a service account whose name matches the query and a member whose name matches the query
- **WHEN** a caller searches
- **THEN** the member results include the member and not the service account

### Requirement: Admin search results carry access fields

When the caller has the `directory.admin.full` permission, each team result SHALL carry `accessLevel` (`L0`, `L1` or `null`). Each member result SHALL carry `memberState` and `isJobAspirant`. A member with no approval record SHALL have `memberState` `PENDING`. The fields SHALL also apply to the `top` results.

#### Scenario: A directory admin searches

- **GIVEN** a caller with `directory.admin.full`
- **WHEN** the caller searches for a term that matches an `L0` team and a `VERIFIED` member
- **THEN** the team result has `accessLevel` `L0`
- **AND** the member result has `memberState` `VERIFIED` and `isJobAspirant` set

### Requirement: Other callers get no access fields

When the caller does not have `directory.admin.full`, the response SHALL not carry `accessLevel`, `memberState` or `isJobAspirant`. The endpoint SHALL not run the access lookups for these callers.

#### Scenario: A signed-in member or investor searches

- **GIVEN** a signed-in caller without `directory.admin.full`
- **WHEN** the caller searches
- **THEN** no result has `accessLevel`, `memberState` or `isJobAspirant`

#### Scenario: A signed-out visitor searches

- **WHEN** a signed-out visitor searches
- **THEN** no result has `accessLevel`, `memberState` or `isJobAspirant`

### Requirement: Results carry only what the header search shows

A result of `GET /v1/global-search/all` SHALL NOT hold the whole document of the search index. Its `source` SHALL hold only what the result row shows and the item itself lacks:

- an event: `eventUrl`;
- a forum thread: `tid`, `cid`, `rootPost` (`timestamp`, author `name` and `image`) and `replies`, only those with a match, each with `pid`, `timestamp` and the author's `name` and `image`;
- a team, a project or a member: no `source`.

The `top` results SHALL follow the same rule. `GET /v1/global-search/autocomplete` is not changed.

#### Scenario: A search finds an event and a member

- **WHEN** a caller searches for a term that matches an event and a member
- **THEN** the event result has a `source` with only `eventUrl`
- **AND** the member result has no `source`, and keeps `name`, `image`, `matches`, `availableToConnect` and `scheduleMeetingCount`

#### Scenario: Two of many replies match

- **GIVEN** a forum thread with 12 replies, 2 of which match
- **WHEN** a caller who can read the forum searches
- **THEN** the thread's `source.replies` has those 2 replies, and their text is in `matches`
