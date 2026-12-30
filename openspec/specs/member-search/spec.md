# member-search Specification

## Purpose

`GET /v1/members-search`, the filtered and paginated member list behind the directory's Members page, and `GET /v1/members-search/stats`, the counts strip above it. The list shows only members the directory shows (`directoryListedMemberWhere()`); every filter narrows that list. Service accounts (`isServiceAccount` true) are not listed. This spec covers the "New this month" quick filter (`isRecent`), the member group collections, the Researchers team focus area filter and its options, the stats and the order so far; the list's other filters are not described here yet.

## Requirements

### Requirement: Service accounts stay off the member list

`directoryListedMemberWhere()` SHALL require `isServiceAccount` false and an `APPROVED` approval. `GET /v1/members-search` and `GET /v1/members-search/stats` SHALL use that filter, so a service account SHALL NOT appear in the list or its counts.

#### Scenario: A service account is approved

- **GIVEN** an approved service account and an approved member
- **WHEN** `GET /v1/members-search` is called
- **THEN** the response lists the member and not the service account

### Requirement: `isRecent` lists only members who joined recently

`GET /v1/members-search` SHALL accept `isRecent`. When it is the query string `true` or the boolean `true`, the results SHALL contain only members whose `createdAt` is within the last `RECENT_RECORD_DURATION_IN_DAYS` days (30 when unset), the same window `GET /v1/members?isRecent=true` uses, and SHALL leave out Job Aspirants (members with the `job_aspirant` policy), approved or not. The New this month set behind the stats and `memberCollection=recent` (`memberSetWhere('recent')`) uses the same rule. Any other value, or no value, SHALL NOT change the results. The window SHALL narrow the other filters and the base directory visibility, never replace them, and `total` and `hasMore` SHALL count only the narrowed results.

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

#### Scenario: A Job Aspirant who joined recently

- **GIVEN** an approved member with the `job_aspirant` policy, created 3 days ago
- **WHEN** `GET /v1/members-search?isRecent=true` is called
- **THEN** that member is not in the results, and not in the New this month count

### Requirement: `collection` selects a member group

`GET /v1/members-search` and `GET /v1/members-search/stats` SHALL accept `collection` with the values `founders`, `researchers`, `investors` and `plStaff`. Both SHALL apply it in `memberSearchWhere`, so the stats count the same members the list shows. No value, or a value outside that list, SHALL add no extra filter. The `roles` filter SHALL stay as it is: a match on a team role, an experience title, or a project role, and an ended role SHALL still count. `collection` SHALL narrow the other filters, never replace them.

A current role is a `TeamMemberRole` whose `endDate` is null or not before now. A current Protocol Labs role is a current role on the team with uid `cldvnyxaf01ynu21k62uopjvg` or the name `Protocol Labs` (any case).

- **founders**: a current role whose text contains `founder` (so `Founder` and `Co-Founder` match). Experience titles and project roles SHALL NOT count. A member with a current Protocol Labs role SHALL NOT match.
- **researchers**: a current role whose text contains `researcher`, `scientist` or `professor` (the substring `research` alone SHALL NOT match), excluding roles whose text contains `market` (such as market or marketing research). Team industry tags (including `DeSci` and `BCI`), experience titles and project roles SHALL NOT count. A member with a current Protocol Labs role SHALL NOT match.
- **investors**: the same investor-profile rule as `isInvestor=true` (`investorMemberWhere`), and not a current Protocol Labs role. `isInvestor` without `collection` SHALL still include Protocol Labs investors.
- **plStaff**: a current Protocol Labs role.

#### Scenario: Founders are current founder roles, not Protocol Labs

- **GIVEN** a listed member with a current `Co-Founder` role on a team that is not Protocol Labs, a listed member whose only `Founder` role has ended, a listed member with `Founder` only as an experience title, and a listed member with a current `Founder` role on Protocol Labs
- **WHEN** `GET /v1/members-search?collection=founders` is called
- **THEN** the response lists only the current `Co-Founder`

#### Scenario: Researchers

- **GIVEN** a listed member with a current `Research Scientist` role, a listed member with a current `Engineer` role on a team tagged `DeSci`, a listed member with a current `Market Researcher` role, and a listed member with a current `Researcher` role on Protocol Labs
- **WHEN** `GET /v1/members-search?collection=researchers` is called
- **THEN** the response lists only the scientist, and not the DeSci engineer, the market researcher, or the Protocol Labs researcher

#### Scenario: Investors leave out Protocol Labs staff

- **GIVEN** a listed investor who is not on Protocol Labs, and a listed investor with a current Protocol Labs role
- **WHEN** `GET /v1/members-search?collection=investors` is called
- **THEN** the response lists only the investor who is not on Protocol Labs, and `GET /v1/members-search?isInvestor=true` lists both

#### Scenario: PL Staff

- **GIVEN** a listed member with a current role on the team named `Protocol Labs`, and a listed member whose Protocol Labs role has ended
- **WHEN** `GET /v1/members-search?collection=plStaff` is called
- **THEN** the response lists only the member with the current role

#### Scenario: Unknown or absent

- **WHEN** `GET /v1/members-search` is called with no `collection`, or with `collection=staff`
- **THEN** the member set is the same as without the param

#### Scenario: Roles search is unchanged

- **GIVEN** a listed member whose only match for `Founder` is an ended experience title
- **WHEN** `GET /v1/members-search?roles=Founder` is called
- **THEN** that member is listed, and `GET /v1/members-search?collection=founders` does not list them

#### Scenario: Stats use the same set

- **WHEN** `GET /v1/members-search/stats?collection=founders` is called
- **THEN** `members` equals the `total` of `GET /v1/members-search?collection=founders`

### Requirement: Stats count the member set the list shows

The system SHALL serve `GET /v1/members-search/stats` with the same query params, guards and no-cache rule as `GET /v1/members-search`, and SHALL ignore `page`, `limit` and `sort`. It SHALL return `200 { members, teams, officeHoursHeld, projects }`, all numbers, counted over the members `GET /v1/members-search` lists for the same params, built from one shared where (`memberSearchWhere`), so the stats never count a member the list would not show:

- `members`: the number of those members; it SHALL equal the list's `total` for the same params.
- `teams`: distinct teams that are the main team (`TeamMemberRole.mainTeam`) of at least one of those members, counting only teams a visitor can open (access level not `L0`, or none) that are not deleted (status not `INACTIVE`).
- `officeHoursHeld`: the sum of `scheduleMeetingCount` over those members, 0 when there are none.
- `projects`: distinct projects that are not deleted (`isDeleted` false), with status `ACTIVE`, and that at least one of those members contributes to (`ProjectContribution`).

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

### Requirement: `researchFocusAreas` narrows to members of listed teams in a focus area

`GET /v1/members-search` and `GET /v1/members-search/stats` SHALL accept `researchFocusAreas`, a list of top-level focus area titles sent as a repeated query param (`researchFocusAreas=A&researchFocusAreas=B`; a single value is a one-element list). Both SHALL apply it in `memberSearchWhere`, AND-ed with every other filter, `collection` included. A member SHALL match when one of their current roles is on a team that, on that same role, is publicly visible and not deleted (access level not `L0`, or none, and status not `INACTIVE`, the rule the stats `teams` count uses) and has a focus area whose top-level ancestor title is one of the given titles (any case; any of the titles). No team industry tag (such as `DeSci` or `BCI`) SHALL be required. No value, or only blank values, SHALL add no filter. A title that names no focus area SHALL match nothing.

#### Scenario: One focus area

- **GIVEN** a listed researcher with a current role on a listed team in `Public Goods` (with no `DeSci` or `BCI` tag), a listed researcher whose only `Public Goods` team role has ended, one whose `Public Goods` team is `L0`, and a listed `Engineer` on a listed `DeSci` team in `Public Goods`
- **WHEN** `GET /v1/members-search?collection=researchers&researchFocusAreas=Public%20Goods` is called
- **THEN** the response lists only the first researcher

#### Scenario: No focus area selected

- **WHEN** `GET /v1/members-search?collection=researchers` is called
- **THEN** the member set is the full Researchers collection, members without a listed team focus area included

#### Scenario: Unknown title

- **WHEN** `GET /v1/members-search?collection=researchers&researchFocusAreas=No%20Such%20Area` is called
- **THEN** the response lists no members

### Requirement: Research focus area options count the Researchers the list would show

The system SHALL serve `GET /v1/members-search/research-focus-areas` with the same query params, guards, interceptors and no-cache rule as `GET /v1/members-search`, ignoring `page`, `limit`, `sort` and `researchFocusAreas`, and always using `collection=researchers`. It SHALL return `200 { items: [{ title, count }] }`: for each top-level focus area (no parent), `count` is the number of members `GET /v1/members-search` would list for the same params with `collection=researchers` and `researchFocusAreas` set to that one title. Items with `count` 0 SHALL be left out. Items SHALL be ordered by `count` descending, then `title` ascending.

#### Scenario: Options with results only

- **GIVEN** three Researchers in `Public Goods`, two in `Digital Human Rights`, two in `Advanced Technologies` and none in a fourth top-level area
- **WHEN** `GET /v1/members-search/research-focus-areas` is called
- **THEN** the response is `{ items: [{ title: 'Public Goods', count: 3 }, { title: 'Advanced Technologies', count: 2 }, { title: 'Digital Human Rights', count: 2 }] }`

#### Scenario: The selection does not shrink the options

- **WHEN** `GET /v1/members-search/research-focus-areas?researchFocusAreas=Public%20Goods` is called
- **THEN** the response equals the one without `researchFocusAreas`

#### Scenario: Other filters apply

- **WHEN** `GET /v1/members-search/research-focus-areas?search=ra` is called
- **THEN** each `count` equals the `total` of `GET /v1/members-search?collection=researchers&search=ra&researchFocusAreas=<title>`, capped at 500 like that `total`

### Requirement: `sort=priority:asc` orders the list by main team priority

The contract (`MemberFilterQueryParams.sort`) SHALL accept `sort` values `name:asc`, `name:desc` and `priority:asc` only. Without `sort` the list SHALL stay in name order (A–Z), so callers that send no `sort` do not change; the Members page sends `priority:asc` for its Default order. With `sort=priority:asc` and no search term, the list SHALL contain the same members, with the same `total` and `hasMore`, as the name order for the same params; only the order SHALL change, and it SHALL be:

1. The `priority` of the member's main team, ascending (lower is more important; the directory stores "NA" as 99). The main team is the team of a current role (`TeamMemberRole.mainTeam` true, `endDate` null or not before now); past roles SHALL NOT count. Members without a current main team, or whose main team has no `priority`, come last. Should a member have two current main teams, the lower priority counts.
2. How much of the profile is filled, descending, using the same weights as `ProfileService.calculateProfileCompleteness` (bio 5, location 5, at least one skill 5, name 5, image 10, GitHub 15, LinkedIn 5, Discord 2, Twitter 3, office hours 5, Telegram 5, at least one member role 5, team or project URL 10, at least one experience 5, at least one project contribution 15). A blank string SHALL NOT count. Name SHALL NOT be a sort key. Equal scores use `uid` ascending, so pages never overlap.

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

- **GIVEN** listed members "Bea" and "Al" whose main teams both have priority 2, and Bea's profile fill score is higher than Al's
- **WHEN** `GET /v1/members-search?sort=priority:asc` is called
- **THEN** "Bea" is listed before "Al"; with equal fill scores, the `uid` decides

#### Scenario: Same set as the name order

- **GIVEN** any filters
- **WHEN** `GET /v1/members-search` is called with `sort=priority:asc` and with `sort=name:asc`
- **THEN** both list the same members across pages, with the same `total`

#### Scenario: Search keeps relevance

- **WHEN** `GET /v1/members-search?search=Ada&sort=priority:asc` is called
- **THEN** the results are in the same relevance order as with `sort=name:asc`
