## ADDED Requirements

### Requirement: Filter options count the teams that the list shows

With `type=Team`, `GET /v1/focus-areas`, `/v1/industry-tags`, `/v1/membership-sources`, `/v1/funding-stages` and `/v1/community-affiliations` SHALL give under each option only teams that `GET /v1/teams-search` lists with no status filter: not `L0` and not inactive, and friends of PL as `plnFriend` says. The priority counts of `GET /v1/teams/filters` SHALL count the same teams. The list and the counts SHALL use one rule. Every option SHALL stay in the answer, also with no team, and a request without `type` SHALL not change.

#### Scenario: An inactive team

- **GIVEN** an industry tag with 3 active teams and 1 inactive team
- **WHEN** the Teams page asks for the tags with `type=Team`
- **THEN** the tag has 3 teams, as many as the list shows with this filter

#### Scenario: A tag with inactive teams only

- **WHEN** all teams of a tag are inactive
- **THEN** the tag is in the answer with no teams
