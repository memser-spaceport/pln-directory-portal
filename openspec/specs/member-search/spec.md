# member-search Specification

## Purpose

`GET /v1/members-search`, the filtered and paginated member list behind the directory's Members page. It lists only members the directory shows (`directoryListedMemberWhere()`); every filter narrows that list. This spec covers the "Joined this month" quick filter so far; the endpoint's other filters are not described here yet.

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
