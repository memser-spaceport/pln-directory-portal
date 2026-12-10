# team-search Specification

## Purpose

`GET /v1/teams-search`, the filtered and paginated team list behind the directory's Teams page (and other callers such as the homepage and the MCP tools). It lists teams whose access level is not `L0`, active teams only unless a Directory Admin asks otherwise; every filter narrows that list, and `followingTotal` counts the followed teams among them. This spec covers the order so far; the filters are not described here yet.

## Requirements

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
