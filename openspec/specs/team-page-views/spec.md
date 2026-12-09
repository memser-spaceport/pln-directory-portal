# team-page-views Specification

## Purpose

Records which signed-in members open which team profile pages, per UTC day (LAB-3507), and since LAB-3554 which signed-out visitors do, by hashed visitor id. It is the data for F1 (LAB-3504), which shows a team who viewed its page; since LAB-3556 F1 also counts the signed-out visitors, as one "outside the network" count. This capability stores views; reading and exclusions belong to F1.

## Requirements

### Requirement: TPV-1. A signed-in member's team page view is recorded

`POST /v1/teams/:uid/views` SHALL use `OptionalUserTokenCheckGuard` (a call with no session is handled by TPV-6), take no body and answer 204. It SHALL count one view of the team by the session member in `TeamPageViewDay` (one row per team, member and UTC day) with one atomic upsert. A call less than 10 seconds after the row's `lastViewedAt` SHALL add no view, still answer 204 and still set `lastViewedAt` to the call, so a member cannot inflate the count by repeating the call; this is the same 10 seconds as the backfill (TPV-4). It SHALL not change the team row or its `updatedAt`, and SHALL not be cached. The frontend calls it once per load of a team profile page.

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

### Requirement: TPV-6. A view by a visitor who is not signed in is recorded (LAB-3554)

`POST /v1/teams/:uid/views` SHALL also accept a call with no session when it carries a valid visitor id in the header `X-Visitor-Id` (a UUID, the value of the frontend's first-party cookie `plVisitorId`). It SHALL then count one view of the team in `TeamPageAnonViewDay` (one row per team, visitor and UTC day) with the same atomic upsert and the same 10-second rule as a signed-in view, and answer 204. The row SHALL hold `visitorHash`, a salted SHA-256 of the visitor id (`VISITOR_ID_HASH_SALT`); the raw id SHALL never be stored or logged. A call whose User-Agent is missing or is a known crawler, headless browser or HTTP tool SHALL answer 204 and store nothing. A call with a session SHALL write only to the signed-in table, even when it also sends a visitor id. A call with no session and no valid visitor id SHALL answer 401. A team that does not exist SHALL answer 404 and store nothing. A visitor who later signs in SHALL not be merged with their anonymous rows. One team SHALL accept at most 100 new anonymous visitors per UTC day (`ANON_NEW_VISITORS_PER_PROFILE_PER_DAY`); over the cap a call from a visitor not yet recorded that day SHALL answer 204 and store nothing, while a visitor already recorded that day still adds views. Rows older than 60 days (`ANON_VIEW_RETENTION_DAYS`) SHALL be deleted by a daily job (`ANON_VIEWS_CLEANUP_CRON`, default 03:30 UTC).

#### Scenario: Signed-out visitor

- **GIVEN** a visitor with no session and the visitor id `V`
- **WHEN** the visitor calls `POST /v1/teams/<uid>/views` twice on the same UTC day, more than 10 seconds apart
- **THEN** one row exists for the team, the hash of `V` and that day, with `views` 2, and no row exists in the signed-in table

#### Scenario: Bot

- **GIVEN** a call with the visitor id `V` and the User-Agent `Googlebot/2.1`
- **WHEN** the call is handled
- **THEN** the answer is 204 and nothing is stored

#### Scenario: No session and no visitor id

- **WHEN** a call has neither a session nor a valid `X-Visitor-Id`
- **THEN** the answer is 401 and nothing is stored

### Requirement: TPV-7. An MCP team lookup is recorded the same way

A successful MCP lookup of one team (`get_team`) and each team in a successful MCP team search (`search_teams`) SHALL write `TeamPageViewDay` with the same upsert and the same 10-second rule as `POST /v1/teams/:uid/views`. A team that does not exist or is `INACTIVE`, and an empty search, SHALL store nothing. The viewer's own team SHALL be stored, and F1 SHALL exclude it when it reads, the same as a page open. A failed write SHALL still return the lookup. A project lookup and an event lookup SHALL store nothing here. Lookups from before this requirement SHALL not be filled in.

#### Scenario: A full team lookup

- **GIVEN** a connected member
- **WHEN** that member's agent loads a live team's full page
- **THEN** one view is stored for that team, that member and today (UTC), the same as a page open

#### Scenario: A team search

- **GIVEN** a search that returns two teams
- **WHEN** the connected member's agent runs it
- **THEN** each of those two teams gains one view by that member

#### Scenario: The member's own team

- **GIVEN** a connected member of the team
- **WHEN** that member's agent loads the team page
- **THEN** the view is stored, and F1 leaves that member off the viewers list

#### Scenario: An empty search

- **WHEN** a team search returns no teams
- **THEN** nothing is stored

#### Scenario: A failed write

- **WHEN** the view write fails after a team was found
- **THEN** the lookup is still returned
