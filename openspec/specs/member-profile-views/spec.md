# member-profile-views Specification

## Purpose

Records which members open which member profile pages, per UTC day (LAB-3546), and since LAB-3554 which signed-out visitors do, by hashed visitor id. It is the data for M1 (LAB-3547), which shows a member who viewed their profile. This capability stores views; reading and exclusions belong to M1.

## Requirements

### Requirement: MPV-1. A signed-in member's profile view is recorded

`POST /v1/members/:uid/views` SHALL use `OptionalUserTokenCheckGuard` (a call with no session is handled by MPV-6), take no body and answer 204. It SHALL count one view of the profile by the session member in `MemberProfileViewDay` (one row per profile, viewer and UTC day) with one atomic upsert. A call less than 10 seconds after the row's `lastViewedAt` SHALL add no view, still answer 204 and still set `lastViewedAt` to the call, so a member cannot inflate the count by repeating the call; this is the same 10 seconds as the backfill (MPV-4). It SHALL not change the member row or its `updatedAt`, and SHALL not be cached. The frontend calls it once per load of a member profile page.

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

### Requirement: MPV-6. A view by a visitor who is not signed in is recorded (LAB-3554)

`POST /v1/members/:uid/views` SHALL also accept a call with no session when it carries a valid visitor id in the header `X-Visitor-Id` (a UUID, the value of the frontend's first-party cookie `plVisitorId`). It SHALL then count one view of the profile in `MemberProfileAnonViewDay` (one row per profile, visitor and UTC day) with the same atomic upsert and the same 10-second rule as a signed-in view, and answer 204. The row SHALL hold `visitorHash`, a salted SHA-256 of the visitor id (`VISITOR_ID_HASH_SALT`); the raw id SHALL never be stored or logged. A call whose User-Agent is missing or is a known crawler, headless browser or HTTP tool SHALL answer 204 and store nothing. A call with a session SHALL write only to the signed-in table, even when it also sends a visitor id. A call with no session and no valid visitor id SHALL answer 401. A profile that does not exist SHALL answer 404 and store nothing. A visitor who later signs in SHALL not be merged with their anonymous rows. One profile SHALL accept at most 100 new anonymous visitors per UTC day (`ANON_NEW_VISITORS_PER_PROFILE_PER_DAY`); over the cap a call from a visitor not yet recorded that day SHALL answer 204 and store nothing, while a visitor already recorded that day still adds views. Rows older than 60 days (`ANON_VIEW_RETENTION_DAYS`) SHALL be deleted by a daily job (`ANON_VIEWS_CLEANUP_CRON`, default 03:30 UTC).

#### Scenario: Signed-out visitor

- **GIVEN** a visitor with no session and the visitor id `V`
- **WHEN** the visitor calls `POST /v1/members/<uid>/views` twice on the same UTC day, more than 10 seconds apart
- **THEN** one row exists for the profile, the hash of `V` and that day, with `views` 2, and no row exists in the signed-in table

#### Scenario: Bot

- **GIVEN** a call with the visitor id `V` and the User-Agent `Googlebot/2.1`
- **WHEN** the call is handled
- **THEN** the answer is 204 and nothing is stored

#### Scenario: No session and no visitor id

- **WHEN** a call has neither a session nor a valid `X-Visitor-Id`
- **THEN** the answer is 401 and nothing is stored

### Requirement: MPV-7. The PostHog backfill reads 30 days of signed-out profile views

`yarn api:backfill-member-profile-anon-views` SHALL read the same PostHog `$pageview` events as MPV-4. A `distinct_id` that matches any member uid SHALL be dropped. Each other distinct id SHALL be stored as `visitorHash`, the salted SHA-256 from MPV-6, never the raw id. The 10-second rule, the 30 UTC days, the live-profile check and the idempotent upsert SHALL match MPV-4 and MPV-5. One profile SHALL keep at most 100 visitors per UTC day, the same cap as MPV-6, chosen in distinct-id order so a rerun writes the same rows. It SHALL write nothing without `--apply`.

#### Scenario: A signed-in distinct id

- **GIVEN** a `$pageview` whose `distinct_id` is a member uid
- **WHEN** the anonymous backfill runs
- **THEN** that event is not written to `MemberProfileAnonViewDay`

#### Scenario: A signed-out distinct id

- **GIVEN** a `$pageview` on `/members/<uid>` whose `distinct_id` matches no member
- **WHEN** the anonymous backfill runs with `--apply`
- **THEN** one row exists for that profile, the hash of the distinct id and that UTC day

### Requirement: MPV-8. An MCP member lookup is recorded the same way

A successful MCP lookup of one member (`get_member`) and each member in a successful MCP member search (`search_members`) SHALL write `MemberProfileViewDay` with the same upsert, the same 10-second rule and the same own-profile rule as `POST /v1/members/:uid/views`. The viewer's own profile, a profile that does not exist or is deleted, and an empty search SHALL store nothing. A failed write SHALL still return the lookup. A project lookup and an event lookup SHALL store nothing here. Lookups from before this requirement SHALL not be filled in.

#### Scenario: A full member lookup

- **GIVEN** a connected member who is not the profile member
- **WHEN** that member's agent loads the other member's full profile
- **THEN** one view is stored for that profile, that member and today (UTC), the same as a page open

#### Scenario: A member search

- **GIVEN** a search that returns two other members
- **WHEN** the connected member's agent runs it
- **THEN** each of those two profiles gains one view by that member

#### Scenario: The member's own profile

- **WHEN** the connected member's agent loads that member's own profile
- **THEN** nothing is stored and the profile is still returned

#### Scenario: An empty search

- **WHEN** a member search returns no members
- **THEN** nothing is stored

#### Scenario: A failed write

- **WHEN** the view write fails after a profile was found
- **THEN** the lookup is still returned
