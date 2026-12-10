# team-search Specification

## Purpose

`GET /v1/teams-search`, the filtered and paginated team list behind the directory's Teams page (and other callers such as the homepage and the MCP tools), and `GET /v1/teams-search/stats`, the counts in the collection header above it. It lists teams whose access level is not `L0`, active teams only unless a Directory Admin asks otherwise; every filter narrows that list, and `followingTotal` counts the followed teams among them. This spec covers the "Joined this month" filter, the stats and the order so far; the other filters are not described here yet.

## Requirements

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

### Requirement: `sort=impact:desc` orders the list by impact

`GET /v1/teams-search` SHALL accept `sort` values `name:asc`, `name:desc` and `impact:desc`; any other value SHALL be rejected. Without `sort` the list SHALL stay in priority order (`priority` ascending, then `uid`), so callers that send no `sort` do not change. With `sort=impact:desc` the list SHALL contain the same teams, with the same `total`, `followingTotal` and `hasMore`, as the priority order for the same params (filters, `searchBy`, `followingOnly`, status and visibility); only the order SHALL change, and it SHALL be:

1. Teams with the `PL Portfolio` community affiliation first.
2. Score, highest first, the sum of:
   - projects it maintains: 4 points per distinct project, not deleted, whose `maintainingTeamUid` is the team, counting at most 5;
   - projects it helps with: 2 points per distinct project, not deleted, that lists the team in `contributingTeams` and is not maintained by it, counting at most 5;
   - events in the last year: 2 points per distinct approved, not deleted event with a guest row for the team (`PLEventGuest.teamUid`) whose start is within the last 365 days up to now, counting at most 10. A guest row with only a location counts once for that location when one of its events started in that window, and not at all when the team also has an event row at that location;
   - news in the last 30 days: 3 points per `TeamNewsItem` of the team whose `eventDate` is within the last 30 days up to now, counting at most 4. The team's own news feed hides no items, so none are left out;
   - members on the Directory: 1 point per distinct member with a current role on the team (no `endDate`, or one not before now) whom the members list shows (`directoryListedMemberWhere()`), counting at most 20;
   - open jobs: 1 point per job opening of the team's own (`boardGroup` null) in a status the job board shows (not in `HIDDEN_JOB_OPENING_STATUSES`), counting at most 5.
3. Name A–Z, then `uid`, so pages never overlap.

The score tops out at 87. `priority` (and `tier`) SHALL NOT affect the impact order: only admins see it. A search term SHALL NOT change the order (teams have no relevance order). Each item SHALL be counted once for the whole matching set in one parameterized query, not per team.

#### Scenario: Portfolio teams lead

- **GIVEN** a team with score 5 in the PL Portfolio, and a team with score 60 that is not
- **WHEN** `GET /v1/teams-search?sort=impact:desc` is called
- **THEN** the portfolio team is listed first

#### Scenario: Caps

- **GIVEN** a team that maintains 8 projects, helps with 3 others and has 30 listed members, and nothing else
- **WHEN** the impact order is computed
- **THEN** its score is 20 + 6 + 20 = 46

#### Scenario: A maintained project is not counted twice

- **GIVEN** a team that maintains a project and is also listed as contributing to it
- **WHEN** the impact order is computed
- **THEN** the project adds 4 points, not 6

#### Scenario: Same set as the priority order

- **GIVEN** any filters, signed in with followed teams
- **WHEN** `GET /v1/teams-search` is called with `sort=impact:desc` and without `sort`
- **THEN** both list the same teams across pages, with the same `total` and `followingTotal`

#### Scenario: Ties

- **GIVEN** two teams outside the portfolio with the same score, "Beta" and "Alpha"
- **WHEN** `GET /v1/teams-search?sort=impact:desc` is called
- **THEN** "Alpha" is listed first

#### Scenario: No sort keeps priority

- **WHEN** `GET /v1/teams-search` is called without `sort`
- **THEN** the teams are in priority order, as before
