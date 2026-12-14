## ADDED Requirements

### Requirement: `collection` selects a member group

`GET /v1/members-search` and `GET /v1/members-search/stats` SHALL accept `collection` with the values `founders`, `researchers`, `investors` and `plStaff`. Both SHALL apply it in `memberSearchWhere`, so the stats count the same members the list shows. No value, or a value outside that list, SHALL add no extra filter. The `roles` filter SHALL stay as it is: a match on a team role, an experience title, or a project role, and an ended role SHALL still count. `collection` SHALL narrow the other filters, never replace them.

A current role is a `TeamMemberRole` whose `endDate` is null or not before now. A current Protocol Labs role is a current role on the team with uid `cldvnyxaf01ynu21k62uopjvg` or the name `Protocol Labs` (any case).

- **founders**: a current role whose text contains `founder` (so `Founder` and `Co-Founder` match). Experience titles and project roles SHALL NOT count. A member with a current Protocol Labs role SHALL NOT match.
- **researchers**: a current role whose text contains `researcher`, `scientist` or `professor` (the substring `research` alone SHALL NOT match), or a current role on a team whose industry tag is `DeSci`, `Frontier Tech` or `BCI`. Experience titles and project roles SHALL NOT count. A member with a current Protocol Labs role SHALL NOT match.
- **investors**: the same investor-profile rule as `isInvestor=true` (`investorMemberWhere`), and not a current Protocol Labs role. `isInvestor` without `collection` SHALL still include Protocol Labs investors.
- **plStaff**: a current Protocol Labs role.

#### Scenario: Founders are current founder roles, not Protocol Labs

- **GIVEN** a listed member with a current `Co-Founder` role on a team that is not Protocol Labs, a listed member whose only `Founder` role has ended, a listed member with `Founder` only as an experience title, and a listed member with a current `Founder` role on Protocol Labs
- **WHEN** `GET /v1/members-search?collection=founders` is called
- **THEN** the response lists only the current `Co-Founder`

#### Scenario: Researchers

- **GIVEN** a listed member with a current `Research Scientist` role, a listed member with a current `Engineer` role on a team tagged `DeSci`, a listed member with a current `Marketing Research` role and no research-team tag, and a listed member with a current `Researcher` role on Protocol Labs
- **WHEN** `GET /v1/members-search?collection=researchers` is called
- **THEN** the response lists the scientist and the DeSci engineer, and not the marketing member or the Protocol Labs researcher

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
