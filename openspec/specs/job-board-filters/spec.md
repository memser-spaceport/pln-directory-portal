# job-board-filters Specification

## Purpose

The filters of the job board list (`GET /v1/job-openings`) and its facets (`GET /v1/job-openings/filters`): which roles a query returns and which counts the rail shows. This spec covers the team type and pay filters (LAB-3514) and the 400 for bad query input. The other filters keep their behavior.

## Requirements

### Requirement: Both endpoints accept one query schema and refuse bad input with 400

The system SHALL parse the query of `GET /v1/job-openings` and `GET /v1/job-openings/filters` with `JobsListQueryParams`. Bad input SHALL give `400` with a message that names each bad parameter. It SHALL NOT give `500`.

#### Scenario: A window that is not a number

- **WHEN** a caller requests `GET /v1/job-openings?windowDays=abc` or `GET /v1/job-openings/filters?windowDays=abc`
- **THEN** the response is `400`

#### Scenario: A cleared filter

- **WHEN** `teamType`, `payMin`, `payCurrency` or `payPeriod` has the empty string as its value
- **THEN** the system treats the parameter as absent. If the remaining pay fields form a partial filter, the response is `400` and names the missing fields

#### Scenario: A repeated or malformed parameter

- **WHEN** one of these parameters has a non-empty invalid value or occurs more than once
- **THEN** the response is `400` and names the parameter

### Requirement: Team type filter

`teamType` SHALL be optional, `portfolio` or `network`. A team SHALL be `portfolio` when it has the community affiliation `PL_PORTFOLIO_COMMUNITY_AFFILIATION` ("PL Portfolio"). Every other team SHALL be `network`. A role in a board group (`boardGroup` set) SHALL be `network` whatever its host team is. The filter SHALL combine with every other filter by AND.

#### Scenario: Portfolio roles

- **WHEN** a caller requests `GET /v1/job-openings?teamType=portfolio`
- **THEN** each returned role belongs to a team with the "PL Portfolio" affiliation

#### Scenario: Network roles

- **WHEN** a caller requests `GET /v1/job-openings?teamType=network`
- **THEN** each returned role belongs to a team without the "PL Portfolio" affiliation, or is in a board group

### Requirement: Board groups

A role with `boardGroup` SHALL be listed in its own group, keyed by `teamUid` and `boardGroup`, not in its host team's group. The group SHALL have no team page: it keeps the host team's `uid` but uses its own name, and SHALL sort by that name. `totalGroups` SHALL count board groups. A list scoped by `teamUid` SHALL leave board-group roles out. Every other group SHALL carry `boardGroup: null`.

#### Scenario: MetaMask under Consensys

- **GIVEN** Consensys has roles of its own and roles with `boardGroup` "MetaMask"
- **WHEN** a caller requests `GET /v1/job-openings`
- **THEN** the response has a Consensys group and a separate MetaMask group, each with its own roles and count
- **AND** the MetaMask group's team has `name` and `boardGroup` "MetaMask", Consensys's `uid`, `teamType` `network`, `logoUrl` null, no focus areas, `inAppApplyAvailable` false and no team-level interest
- **AND** it is never pinned as Protocol Labs

#### Scenario: The Consensys team page

- **WHEN** a caller requests `GET /v1/job-openings?teamUid=<Consensys>`
- **THEN** only Consensys's own roles are returned

### Requirement: Each list group carries its team type

Each group in the `GET /v1/job-openings` response SHALL carry `team.teamType` (`portfolio` or `network`), so the card can show a label. `GET /v1/job-openings/for-you` SHALL keep the shared group shape without `teamType`.

#### Scenario: A portfolio team group

- **GIVEN** a team with the "PL Portfolio" affiliation and an open role
- **WHEN** the list returns its group
- **THEN** `team.teamType` is `portfolio`

### Requirement: Pay filter

`payMin` (a whole number, 0 or more), `payCurrency` (three uppercase letters) and `payPeriod` (`year`, `month` or `hour`) SHALL be given together or not at all. A role SHALL match when it has a public pay range (`payMin`, `payMax`, `payCurrency` and `payPeriod` all set), its `payMax >= payMin`, its currency is equal and its period is equal. The system SHALL NOT convert currencies or periods. A role without pay SHALL NOT match while the filter is on.

#### Scenario: Partial pay filter

- **WHEN** a caller gives `payMin=100000` without `payCurrency` and `payPeriod`
- **THEN** the response is `400` that names `payCurrency` and `payPeriod`

#### Scenario: A range that reaches the minimum

- **GIVEN** a role with pay 150000 to 200000 USD per year
- **WHEN** a caller requests `payMin=180000&payCurrency=USD&payPeriod=year`
- **THEN** the role matches

#### Scenario: No match

- **WHEN** a caller requests `payMin=180000&payCurrency=USD&payPeriod=year`
- **THEN** a role in EUR, a role per month, a role without pay and a role with `payMax` below 180000 do not match

### Requirement: Filters combine with the existing filters

The team type and pay filters SHALL combine by AND with `q`, `roleCategory`, `seniority`, `focus`, `location`, `workMode`, `saved`, `teamUid`, `jobUid`, `since` and `windowDays`. Sort and paging SHALL keep their behavior. `windowDays` SHALL keep the date `postedDate ?? detectionDate`.

#### Scenario: Pay, team type and window together

- **WHEN** a caller requests `teamType=portfolio&payMin=180000&payCurrency=USD&payPeriod=year&windowDays=7`
- **THEN** each returned role is a portfolio role, matches the pay filter and has `postedDate ?? detectionDate` in the last 7 days

### Requirement: Team type and pay facets

`GET /v1/job-openings/filters` SHALL return `teamType`, `payCurrency` and `payPeriod`. Each facet SHALL keep every other filter and SHALL ignore its own filter.

- `teamType` SHALL always hold `portfolio` then `network`, with zero counts included. It SHALL ignore `teamType`.
- `payCurrency` and `payPeriod` SHALL count only roles with a public pay range. They SHALL ignore the whole pay filter (all three parameters). They SHALL leave out a stored currency that is not three uppercase letters, because the filter refuses it as a query value.

#### Scenario: Team type facet with a team type selected

- **WHEN** a caller requests the facets with `teamType=portfolio`
- **THEN** the `network` count still shows the network roles that match the other filters

#### Scenario: Pay facets with a pay filter selected

- **WHEN** a caller requests the facets with `payMin=180000&payCurrency=USD&payPeriod=year`
- **THEN** `payCurrency` and `payPeriod` count every role with a public pay range that matches the other filters

### Requirement: Both forms of a seniority are one level

A role can be stored with the full value of a level ("Senior (L4)") or with its short label ("Senior"). The `seniority` filter SHALL accept either form and SHALL return the roles with both. The facet SHALL have one option per level, the full value, with the sum of both.

#### Scenario: A role with the short label

- **GIVEN** 5 roles with "Senior (L4)" and 2 with "Senior"
- **WHEN** a caller asks for the facets, and then for the list with `seniority=Senior (L4)`
- **THEN** the option "Senior (L4)" has the count 7, and the list has the 7 roles
