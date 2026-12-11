## REMOVED Requirements

### Requirement: `sort=impact:desc` orders the list by impact

**Reason**: LAB-3573 stakeholder feedback (2026-12-10): activity points are not needed now; the Teams page's Default order is team priority again.

**Migration**: the Teams page sends no `sort` for Default, as before LAB-3573. The impact order never reached production.

## ADDED Requirements

### Requirement: `sort` orders the list by priority or name

The contract (`TeamFilterQueryParams.sort`) SHALL accept `sort` values `name:asc` and `name:desc` only. Without `sort` the list SHALL be in priority order (`priority` ascending, then `uid`); with `name:asc` or `name:desc` it SHALL be in name order, then `uid`. The Teams page's Default order sends no `sort`.

Impact order (`sort=impact:desc`, LAB-3573, archived change `2026-12-10-lab-3573-teams-impact-order`) was withdrawn on 2026-12-10 before release (`2026-12-10-lab-3573-members-priority-default`); the contract no longer accepts it.

#### Scenario: No sort keeps priority

- **WHEN** `GET /v1/teams-search` is called without `sort`
- **THEN** the teams are in priority order, then `uid`

#### Scenario: Name order

- **WHEN** `GET /v1/teams-search?sort=name:desc` is called
- **THEN** the teams are in name order Z–A, then `uid`
