## ADDED Requirements

### Requirement: `isRecent` lists only teams that joined recently

`GET /v1/teams-search` SHALL accept `isRecent`. When it is the query string `true` or the boolean `true`, the results SHALL contain only teams whose `createdAt` is within the last `RECENT_RECORD_DURATION_IN_DAYS` days (30 when unset), the same window `GET /v1/teams?isRecent=true` uses (`recentTeamWhere()`). Any other value, or no value, SHALL NOT change the results. The window SHALL narrow the other filters, `followingOnly`, the status filter and the `L0` exclusion, never replace them; `total`, `hasMore` and `followingTotal` SHALL count only the narrowed results, and the impact order SHALL order them as usual.

#### Scenario: Joined this month

- **GIVEN** a listed team created 3 days ago and one created 40 days ago
- **WHEN** `GET /v1/teams-search?isRecent=true` is called
- **THEN** the response lists only the team created 3 days ago, and `total` is 1

#### Scenario: Not set or false

- **GIVEN** the same two teams
- **WHEN** `GET /v1/teams-search` is called without `isRecent`, or with `isRecent=false`
- **THEN** both teams are listed

#### Scenario: Combined with another filter

- **GIVEN** two funds created 3 days ago, "Acme Fund" and "Beta Fund", and a non-fund team created 3 days ago
- **WHEN** `GET /v1/teams-search?isFund=true&searchBy=Acme&isRecent=true` is called
- **THEN** the response lists only "Acme Fund"

#### Scenario: Window from the environment

- **GIVEN** `RECENT_RECORD_DURATION_IN_DAYS=7` and a team created 10 days ago
- **WHEN** `GET /v1/teams-search?isRecent=true` is called
- **THEN** that team is not listed

### Requirement: Stats count the team set the list shows

The system SHALL serve `GET /v1/teams-search/stats` with the same query params, guard (`OptionalUserTokenCheckGuard`), status-filter resolution and 60-second query cache as `GET /v1/teams-search`, and SHALL ignore `page`, `limit` and `sort`. It SHALL return `200 { teams, members, projects, postsThisMonth }`, all numbers, counted over the teams `GET /v1/teams-search` lists for the same params and viewer (`followingOnly` included), built from one shared where (`teamSearchWhere`), so the stats never count a team the list would not show:

- `teams`: the number of those teams; it SHALL equal the list's `total` for the same params.
- `members`: distinct members with a current role on at least one of those teams (no `endDate`, or one not before now) whom the members list shows (`directoryListedMemberWhere()`), as the impact order's members item.
- `projects`: distinct projects, not deleted, that one of those teams maintains (`maintainingTeamUid`) or helps with (`contributingTeams`).
- `postsThisMonth`: `TeamNewsItem`s of those teams whose `eventDate` is within the last 30 days up to now (`TEAM_IMPACT_NEWS_WINDOW_DAYS`), both ends included. As in the impact order, no item is left out.

#### Scenario: Same set as the list

- **GIVEN** 26 listed funds
- **WHEN** `GET /v1/teams-search/stats?isFund=true` and `GET /v1/teams-search?isFund=true` are called
- **THEN** the stats `teams` is 26 and the list `total` is 26

#### Scenario: Past roles

- **GIVEN** a team of the set whose only listed member left it last year (`endDate` in the past)
- **WHEN** the stats are requested
- **THEN** that member is not counted in `members`

#### Scenario: A project counted once

- **GIVEN** a project that one team of the set maintains and another team of the set helps with, and a deleted project the first team maintains
- **WHEN** the stats are requested
- **THEN** `projects` is 1

#### Scenario: News window

- **GIVEN** a team of the set with news dated 30 days ago, 31 days ago and tomorrow
- **WHEN** the stats are requested
- **THEN** `postsThisMonth` is 1

#### Scenario: Following only

- **GIVEN** a signed-in member who follows one team of the set
- **WHEN** `GET /v1/teams-search/stats?followingOnly=true` is called
- **THEN** every figure counts that team only; an anonymous caller gets zeros

#### Scenario: No teams match

- **WHEN** the stats are requested with filters no listed team matches
- **THEN** the response is `{ teams: 0, members: 0, projects: 0, postsThisMonth: 0 }`
