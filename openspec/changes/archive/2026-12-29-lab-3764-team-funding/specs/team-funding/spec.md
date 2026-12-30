## ADDED Requirements

### Requirement: Public funding rounds are stored from verified sources

The system SHALL store a `TeamFundingRound` only when the source URL is public, the fact is about that team, a closed round has a date or an open round has a public raising-now statement, and the job did not invent amount, stage, or investor names.

#### Scenario: A fact without a public source

- **WHEN** an extract returns a round with no public `sourceUrl`
- **THEN** the system does not store that round

### Requirement: Open and recent flags are derived on read

`GET /v1/teams/:uid/funding` SHALL return stored rounds plus `isOpen` and `isRecent`. `RECENT_FUNDING_MONTHS` SHALL be `3`.

#### Scenario: A team is raising now

- **GIVEN** a stored `OPEN` round for the team
- **WHEN** a client requests `GET /v1/teams/:uid/funding`
- **THEN** `isOpen` is true

### Requirement: Fund investments are readable for fund teams

`GET /v1/teams/:uid/investments` SHALL return backed teams for a fund, paginated with `page` and `limit`. An L0 team SHALL follow the team page rule.

#### Scenario: An L0 team is hidden

- **WHEN** a signed-out client requests funding for an L0 team
- **THEN** the API answers 403 with `Team is inactive`

### Requirement: The enrichment job uses public sources only

The job SHALL treat a `FUNDING` news tag as a candidate only and SHALL drop newsletters, grants, and product notes. The cron SHALL stay off unless `IS_TEAM_FUNDING_ENRICHMENT_ENABLED` is `true`.

#### Scenario: The cron flag is off

- **WHEN** `IS_TEAM_FUNDING_ENRICHMENT_ENABLED` is not `true`
- **THEN** the cron does not run
