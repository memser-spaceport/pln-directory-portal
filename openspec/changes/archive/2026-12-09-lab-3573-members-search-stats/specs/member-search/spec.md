## ADDED Requirements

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
