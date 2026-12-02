# team-page-views Specification

## Purpose

Records which signed-in members open which team profile pages, per UTC day (LAB-3507). It is the data for F1 (LAB-3504), which shows a team who viewed its page. This capability stores views; reading and exclusions belong to F1.

## Requirements

### Requirement: TPV-1. A signed-in member's team page view is recorded

`POST /v1/teams/:uid/views` SHALL use the existing `UserTokenValidation` guard, take no body and answer 204. It SHALL count one view of the team by the session member in `TeamPageViewDay` (one row per team, member and UTC day) with one atomic upsert. A call less than 10 seconds after the row's `lastViewedAt` SHALL add no view, still answer 204 and still set `lastViewedAt` to the call, so a member cannot inflate the count by repeating the call; this is the same 10 seconds as the backfill (TPV-4). It SHALL not change the team row or its `updatedAt`, and SHALL not be cached. The frontend calls it once per load of a team profile page.

#### Scenario: First view of the day

- **GIVEN** a signed-in member who has not viewed the team today (UTC)
- **WHEN** the member calls `POST /v1/teams/<uid>/views`
- **THEN** the response is 204 and a row for the team, the member and today (UTC) holds `views = 1` and `lastViewedAt` of the call

#### Scenario: Another view on the same day

- **GIVEN** a row for the team, the member and today (UTC) whose `lastViewedAt` is at least 10 seconds old
- **WHEN** the member calls `POST /v1/teams/<uid>/views` again
- **THEN** the same row holds one more view and the new `lastViewedAt`

#### Scenario: A repeated call within 10 seconds

- **GIVEN** a row for the team, the member and today (UTC) whose `lastViewedAt` is less than 10 seconds old
- **WHEN** the member calls `POST /v1/teams/<uid>/views` again, once or in a loop
- **THEN** each response is 204, the row keeps the same number of views and `lastViewedAt` is the time of the last call

#### Scenario: A view on a new UTC day

- **GIVEN** a row for the team and the member for yesterday (UTC)
- **WHEN** the member calls `POST /v1/teams/<uid>/views` today
- **THEN** a new row for today is written with `views = 1`, and yesterday's row is unchanged

### Requirement: TPV-2. Only a valid session member and a live team are recorded

The endpoint SHALL answer 401 without a valid session, 403 when the session email has no member or the member is deleted or `Rejected`, and 404 when the team does not exist or its status is `INACTIVE`. In each of these cases it SHALL store nothing.

#### Scenario: A signed-out visitor

- **WHEN** `POST /v1/teams/<uid>/views` is called without a valid session
- **THEN** the response is 401 and nothing is stored

#### Scenario: An unknown or deleted team

- **GIVEN** a signed-in member
- **WHEN** the member calls `POST /v1/teams/<uid>/views` for a uid with no team, or for a team with status `INACTIVE`
- **THEN** the response is 404 and nothing is stored

#### Scenario: A member who is not eligible

- **WHEN** the session email has no member, or the member is deleted or `Rejected`
- **THEN** the response is 403 and nothing is stored

### Requirement: TPV-3. Exclusions are applied when the views are read

The write SHALL not filter the viewer. Views of the member's own team, of PL Infra members and of bots SHALL be stored, and the reader (F1) SHALL exclude them.

#### Scenario: A member views their own team

- **GIVEN** a signed-in member of the team
- **WHEN** the member calls `POST /v1/teams/<uid>/views`
- **THEN** the view is recorded like any other view

### Requirement: TPV-4. The PostHog backfill reads 30 days of team page views

`yarn api:backfill-team-page-views` SHALL read PostHog `$pageview` events of the last 30 UTC days on `/teams/<uid>` and `/teams/<uid>/`, with `distinct_id` as the member uid. Events of one member on one team page less than 10 seconds apart SHALL count as one view. It SHALL write only teams and members that `POST /v1/teams/:uid/views` accepts.

#### Scenario: Other pages of a team

- **GIVEN** `$pageview` events on `/teams/<uid>/applicants` or `/teams/<uid>/fundraising`
- **WHEN** the backfill runs
- **THEN** those events are not counted

#### Scenario: A full page load

- **GIVEN** two `$pageview` events of one member on one team page 1 second apart
- **WHEN** the backfill runs
- **THEN** they count as one view

### Requirement: TPV-5. The PostHog backfill is idempotent

The backfill SHALL write nothing without `--apply`. On an existing row it SHALL keep the larger view count and the later `lastViewedAt`.

#### Scenario: A rerun

- **GIVEN** the backfill has run with `--apply`
- **WHEN** it runs again with `--apply` on the same PostHog data
- **THEN** every row is unchanged

#### Scenario: A day the endpoint already counted

- **GIVEN** a row with `views = 3` written by the endpoint
- **WHEN** the backfill finds 2 views for the same team, member and day
- **THEN** the row keeps `views = 3`

#### Scenario: A dry run

- **WHEN** the backfill runs without `--apply`, or with `--dry-run`
- **THEN** it prints the counts and writes nothing
