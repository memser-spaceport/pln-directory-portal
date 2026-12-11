## ADDED Requirements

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
