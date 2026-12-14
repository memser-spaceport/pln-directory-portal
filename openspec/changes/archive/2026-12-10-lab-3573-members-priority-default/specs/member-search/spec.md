## REMOVED Requirements

### Requirement: `sort=impact:desc` orders the list by impact

**Reason**: LAB-3573 stakeholder feedback (2026-12-10): activity points are not needed now; the Members page's Default order is the priority of each member's team.

**Migration**: the Members page sends `sort=priority:asc` for Default instead of `impact:desc`. The impact order never reached production.

## ADDED Requirements

### Requirement: `sort=priority:asc` orders the list by main team priority

The contract (`MemberFilterQueryParams.sort`) SHALL accept `sort` values `name:asc`, `name:desc` and `priority:asc` only. Without `sort` the list SHALL stay in name order (A–Z), so callers that send no `sort` do not change; the Members page sends `priority:asc` for its Default order. With `sort=priority:asc` and no search term, the list SHALL contain the same members, with the same `total` and `hasMore`, as the name order for the same params; only the order SHALL change, and it SHALL be:

1. The `priority` of the member's main team, ascending (lower is more important; the directory stores "NA" as 99). The main team is the team of a current role (`TeamMemberRole.mainTeam` true, `endDate` null or not before now); past roles SHALL NOT count. Members without a current main team, or whose main team has no `priority`, come last. Should a member have two current main teams, the lower priority counts.
2. Name A–Z, then `uid`, so pages never overlap.

The order SHALL be computed for the whole matching set in one parameterized query and paged there (`memberPriorityOrder`), not per member.

With a non-empty search term the list SHALL stay in relevance order (then name A–Z), as before this sort existed, whatever `sort` says.

Impact order (`sort=impact:desc`, LAB-3573, archived change `2026-12-10-lab-3573-members-impact-order`) was withdrawn on 2026-12-10 before release (`2026-12-10-lab-3573-members-priority-default`); the contract no longer accepts it.

#### Scenario: Team priority first

- **GIVEN** listed members "Zed" whose main team has priority 1, "Ada" whose main team has priority 3, and "Bob" with no main team
- **WHEN** `GET /v1/members-search?sort=priority:asc` is called
- **THEN** the order is Zed, Ada, Bob

#### Scenario: Past roles do not count

- **GIVEN** a listed member whose only main team role, on a priority 1 team, ended last month
- **WHEN** `GET /v1/members-search?sort=priority:asc` is called
- **THEN** the member is listed with the members who have no main team

#### Scenario: Ties

- **GIVEN** listed members "Bea" and "Al" whose main teams both have priority 2
- **WHEN** `GET /v1/members-search?sort=priority:asc` is called
- **THEN** "Al" is listed before "Bea"; with equal names, the `uid` decides

#### Scenario: Same set as the name order

- **GIVEN** any filters
- **WHEN** `GET /v1/members-search` is called with `sort=priority:asc` and with `sort=name:asc`
- **THEN** both list the same members across pages, with the same `total`

#### Scenario: Search keeps relevance

- **WHEN** `GET /v1/members-search?search=Ada&sort=priority:asc` is called
- **THEN** the results are in the same relevance order as with `sort=name:asc`
