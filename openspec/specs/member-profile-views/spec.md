# member-profile-views Specification

## Purpose

Records which signed-in members open which member profile pages, per UTC day (LAB-3546). It is the data for M1 (LAB-3547), which shows a member who viewed their profile. This capability stores views; reading and exclusions belong to M1.

## Requirements

### Requirement: MPV-1. A signed-in member's profile view is recorded

`POST /v1/members/:uid/views` SHALL use the existing `UserTokenValidation` guard, take no body and answer 204. It SHALL count one view of the profile by the session member in `MemberProfileViewDay` (one row per profile, viewer and UTC day) with one atomic upsert. A call less than 10 seconds after the row's `lastViewedAt` SHALL add no view, still answer 204 and still set `lastViewedAt` to the call, so a member cannot inflate the count by repeating the call; this is the same 10 seconds as the backfill (MPV-4). It SHALL not change the member row or its `updatedAt`, and SHALL not be cached. The frontend calls it once per load of a member profile page.

#### Scenario: First view of the day

- **GIVEN** a signed-in member who has not viewed the profile today (UTC)
- **WHEN** the member calls `POST /v1/members/<uid>/views`
- **THEN** the response is 204 and a row for the profile, the viewer and today (UTC) holds `views = 1` and `lastViewedAt` of the call

#### Scenario: Another view on the same day

- **GIVEN** a row for the profile, the viewer and today (UTC) whose `lastViewedAt` is at least 10 seconds old
- **WHEN** the viewer calls `POST /v1/members/<uid>/views` again
- **THEN** the same row holds one more view and the new `lastViewedAt`

#### Scenario: A repeated call within 10 seconds

- **GIVEN** a row whose `lastViewedAt` is less than 10 seconds old
- **WHEN** the viewer calls the endpoint again, once or in a loop
- **THEN** each response is 204, the row keeps the same number of views and `lastViewedAt` is the time of the last call

### Requirement: MPV-2. Only a valid session member and a live profile are recorded

The endpoint SHALL answer 401 without a valid session, 403 when the session email has no member or the member is deleted or `Rejected`, and 404 when the profile member does not exist or is deleted. In each of these cases it SHALL store nothing.

#### Scenario: A signed-out visitor

- **WHEN** `POST /v1/members/<uid>/views` is called without a valid session
- **THEN** the response is 401 and nothing is stored

#### Scenario: An unknown or deleted profile

- **GIVEN** a signed-in member
- **WHEN** the member calls the endpoint for a uid with no member, or a deleted member
- **THEN** the response is 404 and nothing is stored

### Requirement: MPV-3. A member's own profile is not recorded

When the session member is the profile member the endpoint SHALL answer 204 and store nothing. Other exclusions (PL Infra members, bots) SHALL not be applied at write: the reader (M1) applies them.

#### Scenario: A member opens their own profile

- **GIVEN** a signed-in member
- **WHEN** the member calls `POST /v1/members/<own uid>/views`
- **THEN** the response is 204 and nothing is stored

### Requirement: MPV-4. The PostHog backfill reads 30 days of profile views

`yarn api:backfill-member-profile-views` SHALL read PostHog `$pageview` events of the last 30 UTC days on `/members/<uid>` and `/members/<uid>/`, with `distinct_id` as the viewer uid. Events of one viewer on one profile less than 10 seconds apart SHALL count as one view. Subpages are not profile views. It SHALL drop a viewer's own profile and write only profiles and viewers that `POST /v1/members/:uid/views` accepts.

#### Scenario: A full page load

- **GIVEN** two `$pageview` events of one viewer on one profile 1 second apart
- **WHEN** the backfill runs
- **THEN** they count as one view

### Requirement: MPV-5. The PostHog backfill is idempotent

The backfill SHALL write nothing without `--apply`. On an existing row it SHALL keep the larger view count and the later `lastViewedAt`.

#### Scenario: A rerun

- **GIVEN** the backfill has run with `--apply`
- **WHEN** it runs again with `--apply` on the same PostHog data
- **THEN** every row is unchanged

#### Scenario: A dry run

- **WHEN** the backfill runs without `--apply`, or with `--dry-run`
- **THEN** it prints the counts and writes nothing
