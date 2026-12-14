# job-openings-ingest Specification

## Purpose

How the crawler ingest `POST /v1/service/job-openings/ingest` writes structured pay and equity on crawler-owned job openings (LAB-3412). Ownership and the other update fields are in `docs/JOB_BOARD_OWNERSHIP.md`.

## Requirements

### Requirement: JI-1. Crawler pay is all four fields or none

The ingest SHALL accept optional `payMin`, `payMax`, `payCurrency` and `payPeriod` on each item. It SHALL validate them with the integration rules (`PaySchema`): whole non-negative numbers, `payMin <= payMax`, a three-letter uppercase currency, and a period of `year`, `month` or `hour`. An amount above 2,147,483,647 SHALL be invalid. When one field is missing or any field is invalid, the ingest SHALL write `null` to all four. Pay SHALL NOT fail the item.

#### Scenario: Valid pay

- **GIVEN** an item with `payMin 120000`, `payMax 150000`, `payCurrency "USD"`, `payPeriod "year"`
- **WHEN** the crawler ingests it
- **THEN** the row stores all four values

#### Scenario: Partial or invalid pay

- **GIVEN** an item with only `payMin` and `payCurrency`, or with `payPeriod "week"`
- **WHEN** the crawler ingests it
- **THEN** the item counts as created or updated, and all four pay fields are `null`

### Requirement: JI-2. The source overwrites pay and equity on every write

On create and on update of a crawler-owned row, the ingest SHALL write the resolved pay fields and `equityNote`, including `null`. `equityNote` SHALL be independent of pay: a trimmed value of 1 to 500 characters is stored, and anything else stores `null`. A row owned by `INTEGRATION` or `MANUAL` SHALL stay skipped and unchanged.

#### Scenario: The source removed pay

- **GIVEN** a crawler-owned row with stored pay
- **WHEN** the crawler ingests the same dedupKey without pay
- **THEN** all four pay fields and `equityNote` become `null`

#### Scenario: Integration-owned row

- **GIVEN** a row with `managedBy INTEGRATION`
- **WHEN** the crawler ingests its dedupKey with pay
- **THEN** the row is skipped and its pay does not change

### Requirement: JI-3. Explicit null clears optional source facts

When an item carries `workMode: null`, `seniority: null`, or `postedDate: null`, the update SHALL write `null`. An absent field SHALL leave the stored value unchanged. Stored `workMode` values SHALL be `remote`, `hybrid` or `in-office`.

### Requirement: JI-4. Board group

An item MAY carry `boardGroup`, the name of a source board listed as its own group under `teamUid` (for example "MetaMask" under Consensys). The stored value SHALL be trimmed and 1 to 100 characters; anything else SHALL store null. On update, an item carrying `boardGroup` (including `null`) SHALL write it, and an item without the field SHALL leave it unchanged.

#### Scenario: A closure item without the field

- **GIVEN** a stored MetaMask role with `boardGroup` "MetaMask"
- **WHEN** an item for it arrives without `boardGroup`
- **THEN** the role keeps `boardGroup` "MetaMask"

### Requirement: JI-5. Last successful refresh per team

The team enrichment batch (`POST /v1/service/team-enrichment/batch`) MAY carry `lastSuccessfulRefreshAt` per item; the crawler sends it only after it read the team's board successfully. An item with the field SHALL store it on `TeamJobEnrichment`. An item without it SHALL leave the stored value unchanged, so a failed run never clears it. `GET /v1/service/teams-with-enrichment` SHALL return it (or `null`).

#### Scenario: A failed run after a good one

- **GIVEN** a team whose stored `lastSuccessfulRefreshAt` is 1 December
- **WHEN** a run on 7 December fails to read the board and sends no `lastSuccessfulRefreshAt`
- **THEN** the stored value stays 1 December

### Requirement: JI-6. The crawler gets every team

`GET /v1/service/teams-with-enrichment` without a `priority` filter SHALL return teams of every priority, including teams with none. The crawler chooses its own set (PL Portfolio, not Discontinued). A `priority` filter SHALL still narrow the list.

#### Scenario: A priority 5 portfolio team

- **GIVEN** a PL Portfolio team with priority 5
- **WHEN** the crawler pages through `teams-with-enrichment` with no filter
- **THEN** the team is in the list

### Requirement: JI-7. A hide flag survives the crawl

The crawler update SHALL NOT write `inactiveAt` or `restoredAt`. A `MANUAL` row SHALL stay skipped. Hiding a role and bringing it back are not ingest fields.

#### Scenario: A hidden crawler row is seen again

- **GIVEN** a crawler-owned row with `inactiveAt` set
- **WHEN** the crawler ingests the same dedupKey
- **THEN** `inactiveAt` is unchanged
