# team-search Specification

## Purpose

`GET /v1/teams-search`, the filtered and paginated team list behind the directory's Teams page (and other callers such as the homepage and the MCP tools), and `GET /v1/teams-search/stats`, the counts in the collection header above it. It lists teams whose access level is not `L0`, active teams only unless a Directory Admin asks otherwise; every filter narrows that list, and `followingTotal` counts the followed teams among them. This spec covers the "New this month" filter (`isRecent`), the stats and the order so far; the other filters are not described here yet.

## Requirements

### Requirement: `isRecent` lists only teams that joined recently

`GET /v1/teams-search` SHALL accept `isRecent`. When it is the query string `true` or the boolean `true`, the results SHALL contain only teams whose `createdAt` is within the last `RECENT_RECORD_DURATION_IN_DAYS` days (30 when unset), the same window `GET /v1/teams?isRecent=true` uses (`recentTeamWhere()`). Any other value, or no value, SHALL NOT change the results. The window SHALL narrow the other filters, `followingOnly`, the status filter and the `L0` exclusion, never replace them; `total`, `hasMore` and `followingTotal` SHALL count only the narrowed results, and `sort` SHALL order them as usual.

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
- `members`: distinct members with a current role on at least one of those teams (no `endDate`, or one not before now) whom the members list shows (`directoryListedMemberWhere()`).
- `projects`: distinct projects, not deleted, that one of those teams maintains (`maintainingTeamUid`) or helps with (`contributingTeams`).
- `postsThisMonth`: `TeamNewsItem`s of those teams whose `eventDate` is within the last 30 days up to now (`TEAM_STATS_NEWS_WINDOW_DAYS`), both ends included. The team's own news feed hides no items, so none is left out.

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

### Requirement: `sort` orders the list by priority or name

The contract (`TeamFilterQueryParams.sort`) SHALL accept `sort` values `name:asc` and `name:desc` only. Without `sort` the list SHALL be in priority order (`priority` ascending, then `uid`); with `name:asc` or `name:desc` it SHALL be in name order, then `uid`. The Teams page's Default order sends no `sort`.

Impact order (`sort=impact:desc`, LAB-3573, archived change `2026-12-10-lab-3573-teams-impact-order`) was withdrawn on 2026-12-10 before release (`2026-12-10-lab-3573-members-priority-default`); the contract no longer accepts it.

#### Scenario: No sort keeps priority

- **WHEN** `GET /v1/teams-search` is called without `sort`
- **THEN** the teams are in priority order, then `uid`

#### Scenario: Name order

- **WHEN** `GET /v1/teams-search?sort=name:desc` is called
- **THEN** the teams are in name order Z–A, then `uid`

### Requirement: Filter options count the teams that the list shows

With `type=Team`, `GET /v1/focus-areas`, `/v1/industry-tags`, `/v1/membership-sources`, `/v1/funding-stages` and `/v1/community-affiliations` SHALL give under each option only teams that `GET /v1/teams-search` lists with no status filter: not `L0` and not inactive, and friends of PL as `plnFriend` says. The priority counts of `GET /v1/teams/filters` SHALL count the same teams. The list and the counts SHALL use one rule. Every option SHALL stay in the answer, also with no team, and a request without `type` SHALL not change.

#### Scenario: An inactive team

- **GIVEN** an industry tag with 3 active teams and 1 inactive team
- **WHEN** the Teams page asks for the tags with `type=Team`
- **THEN** the tag has 3 teams, as many as the list shows with this filter

#### Scenario: A tag with inactive teams only

- **WHEN** all teams of a tag are inactive
- **THEN** the tag is in the answer with no teams
