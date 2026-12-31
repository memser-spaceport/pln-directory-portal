# team-funding Specification

## Purpose

Store verified public fundraising rounds and fund investments, fill them with an enrichment job that runs on the 1st and 15th, and expose read APIs for later UI. Open and recent flags are derived on read.

## Requirements

### Requirement: Public funding rounds are stored from verified sources

The system SHALL store a `TeamFundingRound` only when the source URL is public, the fact is about that team, a closed round has a date or an open round has a public raising-now statement, and the job did not invent amount, stage, or investor names. The system SHALL NOT reuse `TeamFundraisingProfile` or `PlPortfolioTeamMeta`.

#### Scenario: A closed round with a public source

- **WHEN** a public page states that team Acme closed a Series A on a given date
- **THEN** the system stores a `CLOSED` round for Acme with that source URL

#### Scenario: A fact without a public source

- **WHEN** an extract returns a round with no public `sourceUrl`
- **THEN** the system does not store that round

### Requirement: Open and recent flags are derived on read

`GET /v1/teams/:uid/funding` SHALL return stored rounds plus `isOpen` and `isRecent`. `isOpen` SHALL be true when any stored round has status `OPEN`. `isRecent` SHALL be true when any `CLOSED` round has `announcedAt` in the last `RECENT_FUNDING_MONTHS` months. The constant SHALL be `3`. The system SHALL NOT store those flags.

#### Scenario: A team is raising now

- **GIVEN** a stored `OPEN` round for the team
- **WHEN** a client requests `GET /v1/teams/:uid/funding`
- **THEN** `isOpen` is true

#### Scenario: A closed round older than 3 months

- **GIVEN** the only closed round was announced more than 3 months ago
- **WHEN** a client requests `GET /v1/teams/:uid/funding`
- **THEN** `isRecent` is false

### Requirement: Fund investments are readable for fund teams

`GET /v1/teams/:uid/investments` SHALL return backed teams for a fund, paginated with `page` and `limit`. The route SHALL use the same visibility rule as `GET /v1/teams/:uid`. A team that is not a fund SHALL receive 400. An L0 team SHALL follow the team page rule.

#### Scenario: A public fund lists investments

- **WHEN** a client requests investments for a public fund
- **THEN** the response contains `page`, `limit`, `total`, and `items`

#### Scenario: A startup requests investments

- **WHEN** a client requests investments for a team that is not a fund
- **THEN** the API answers 400

#### Scenario: An L0 team is hidden

- **WHEN** a signed-out client requests funding for an L0 team
- **THEN** the API answers 403 with `Team is inactive`

### Requirement: The enrichment job uses public sources only

The job SHALL run at 03:00 UTC on the 1st and 15th of each month unless `TEAM_FUNDING_ENRICHMENT_CRON` overrides that schedule. The job SHALL re-check a team only when its last run is older than 14 days. The job SHALL read `TeamNewsItem` rows, the team website and blog, a public Crunchbase page when `crunchbaseHandler` exists, a public fund portfolio page, and a public Dealroom page when the slug match is clear. A `FUNDING` news tag SHALL be a candidate only. The job SHALL drop newsletters, grants, and product notes. The job SHALL skip a Crunchbase or Dealroom page that is blocked, requires login, or hides amounts. Extract SHALL use the Anthropic provider with `claude-sonnet-5-6`. Extract SHALL NOT follow `AI_PROVIDER` or `CLAUDE_MODEL`. The job SHALL NOT write Affinity, warehouse, Demo Day, or Investor DB values. The job SHALL NOT replace Investment Focus enrichment.

#### Scenario: Noisy FUNDING news

- **WHEN** a `FUNDING` news item is a newsletter, grant, or product note
- **THEN** the job does not treat it as a raise

#### Scenario: The cron flag is off

- **WHEN** `IS_TEAM_FUNDING_ENRICHMENT_ENABLED` is not `true`
- **THEN** the cron does not run

#### Scenario: Extract uses Sonnet 5.6

- **WHEN** the job extracts facts from public pages
- **THEN** the model call uses provider `anthropic` and model `claude-sonnet-5-6`

### Requirement: Manual run uses service auth

`POST /v1/service/team-funding/run` SHALL require `ServiceAuthGuard`. The job SHALL skip a tick while a run is already in progress on that pod.

#### Scenario: A second run while locked

- **WHEN** a run is already in progress
- **THEN** the job skips the new run
