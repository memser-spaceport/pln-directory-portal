# member-search Specification

## Purpose

`GET /v1/members-search`, the filtered and paginated member list behind the directory's Members page, and `GET /v1/members-search/stats`, the counts strip above it. The list shows only members the directory shows (`directoryListedMemberWhere()`); every filter narrows that list. This spec covers the "Joined this month" quick filter, the stats and the impact order so far; the list's other filters are not described here yet.

## Requirements

### Requirement: `isRecent` lists only members who joined recently

`GET /v1/members-search` SHALL accept `isRecent`. When it is the query string `true` or the boolean `true`, the results SHALL contain only members whose `createdAt` is within the last `RECENT_RECORD_DURATION_IN_DAYS` days (30 when unset), the same window `GET /v1/members?isRecent=true` uses. Any other value, or no value, SHALL NOT change the results. The window SHALL narrow the other filters and the base directory visibility, never replace them, and `total` and `hasMore` SHALL count only the narrowed results.

#### Scenario: Joined this month

- **GIVEN** a listed member created 3 days ago and a listed member created 90 days ago
- **WHEN** `GET /v1/members-search?isRecent=true` is called
- **THEN** the response lists only the member created 3 days ago, and `total` is 1

#### Scenario: Not set or false

- **GIVEN** the same two members
- **WHEN** `GET /v1/members-search` is called without `isRecent`, or with `isRecent=false`
- **THEN** both members are listed

#### Scenario: Combined with another filter

- **GIVEN** a listed member named Ada created 3 days ago, a listed member named Ada created 90 days ago, and a listed member named Bob created 3 days ago
- **WHEN** `GET /v1/members-search?search=Ada&isRecent=true` is called
- **THEN** the response lists only the Ada created 3 days ago

#### Scenario: Window from the environment

- **GIVEN** `RECENT_RECORD_DURATION_IN_DAYS=7` and a listed member created 10 days ago
- **WHEN** `GET /v1/members-search?isRecent=true` is called
- **THEN** that member is not listed

### Requirement: Stats count the member set the list shows

The system SHALL serve `GET /v1/members-search/stats` with the same query params, guards and no-cache rule as `GET /v1/members-search`, and SHALL ignore `page`, `limit` and `sort`. It SHALL return `200 { members, teams, officeHoursHeld, projects }`, all numbers, counted over the members `GET /v1/members-search` lists for the same params, built from one shared where (`memberSearchWhere`), so the stats never count a member the list would not show:

- `members`: the number of those members; it SHALL equal the list's `total` for the same params.
- `teams`: distinct teams that are the main team (`TeamMemberRole.mainTeam`) of at least one of those members, counting only teams a visitor can open (access level not `L0`, or none) that are not deleted (status not `INACTIVE`).
- `officeHoursHeld`: the sum of `scheduleMeetingCount` over those members, 0 when there are none.
- `projects`: distinct projects that are not deleted (`isDeleted` false) and that at least one of those members contributes to (`ProjectContribution`).

#### Scenario: Founders

- **GIVEN** two listed founders, each with a different visible main team, 10 and 7 scheduled meetings, and contributions to 3 projects between them, one of which both contribute to
- **WHEN** `GET /v1/members-search/stats?roles=Founder&roles=Co-founder%20%26%20CEO` is called
- **THEN** the response is `{ members: 2, teams: 2, officeHoursHeld: 17, projects: 3 }`, and `GET /v1/members-search` with the same params has `total` 2

#### Scenario: Teams that are not main teams or not visible

- **GIVEN** a listed member whose main team is `L0`, and who has a non-main role in a visible team
- **WHEN** the stats are requested for that member
- **THEN** `teams` is 0

#### Scenario: Deleted projects

- **GIVEN** a listed member who contributes only to a deleted project
- **WHEN** the stats are requested for that member
- **THEN** `projects` is 0

#### Scenario: Paging params

- **WHEN** `GET /v1/members-search/stats?page=2&limit=1&sort=name:desc` is called
- **THEN** the response equals the one without those params

#### Scenario: No members match

- **WHEN** the stats are requested with filters no listed member matches
- **THEN** the response is `{ members: 0, teams: 0, officeHoursHeld: 0, projects: 0 }`

### Requirement: `sort=impact:desc` orders the list by impact

`GET /v1/members-search` SHALL accept `sort` values `name:asc`, `name:desc` and `impact:desc`; any other value SHALL be rejected. Without `sort` the list SHALL stay in name order (A–Z). With `sort=impact:desc` and no search term, the list SHALL contain the same members, with the same `total` and `hasMore`, as the name order for the same params; only the order SHALL change, and it SHALL be:

1. Members whose main team (`TeamMemberRole.mainTeam`, team access level not `L0`, or none) has the `PL Portfolio` community affiliation first.
2. Score, highest first, the sum of:
   - office hours held: 2 points per booking (`scheduleMeetingCount`, the number the stats strip sums), counting at most 10;
   - projects: 3 points per distinct project the member contributes to that is not deleted (as the stats `projects`), counting at most 5;
   - events in the last year: 1 point per distinct approved, not deleted event they are a guest of whose start is within the last 365 days up to now, counting at most 10. A guest row with only a location counts once for that location when one of its events started in that window, and not at all when the member also has an event row at that location;
   - team lead: 4 points when the member leads any team whose access level is not `L0` (or none);
   - office hours open: 2 points when `officeHours` is not empty after trimming.
3. Last activity, latest first: the latest of the newest `SCHEDULE_MEETING` interaction booked with the member, the start of the latest event they attended that started by now, and the member's `updatedAt`.
4. Name A–Z, then `uid`, so pages never overlap.

With a non-empty search term the list SHALL stay in relevance order whatever `sort` says.

#### Scenario: Portfolio founders lead

- **GIVEN** a listed member with score 4 whose main team is in the PL Portfolio, and a listed member with score 30 whose main team is not
- **WHEN** `GET /v1/members-search?sort=impact:desc` is called
- **THEN** the portfolio member is listed first

#### Scenario: Caps

- **GIVEN** a listed member with 25 office hours held and 8 projects, and nothing else
- **WHEN** the impact order is computed
- **THEN** their score is 20 + 15 = 35

#### Scenario: Same set as the name order

- **GIVEN** any filters
- **WHEN** `GET /v1/members-search` is called with `sort=impact:desc` and with `sort=name:asc`
- **THEN** both list the same members across pages, with the same `total`

#### Scenario: Ties

- **GIVEN** two listed members outside the portfolio with the same score, one who was booked yesterday and one whose last activity was a month ago
- **WHEN** `GET /v1/members-search?sort=impact:desc` is called
- **THEN** the member booked yesterday is listed first; with equal last activity, the name decides

#### Scenario: Search ignores impact

- **WHEN** `GET /v1/members-search?search=Ada&sort=impact:desc` is called
- **THEN** the results are in the same relevance order as without `sort`
