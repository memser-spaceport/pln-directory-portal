## ADDED Requirements

### Requirement: Event hosts carry a directory match

The event list (`GET /v1/irl/events`: `host`, each `coHosts` item) and the event read (`GET /v1/irl/events/:uid`: `details.host`, each `details.coHosts` item) SHALL add `match` to each host and co-host: `{ kind, uid, image }` with `kind` `member` or `team`, or `null`. Every other field of `host` and `coHosts` SHALL keep its value. Sponsors SHALL get no `match`. The match SHALL be worked out on every read, for every event, whatever its source.

#### Scenario: A team hosts the event

- **GIVEN** an approved event with host "Protocol Labs" and one live public team named "Protocol Labs" with a logo
- **WHEN** a signed-out viewer reads the list and the event
- **THEN** in both, the host is `{ name: "Protocol Labs", logo: <as before>, match: { kind: "team", uid: <team uid>, image: <team logo URL> } }`

#### Scenario: A member co-hosts the event

- **GIVEN** an event with co-host "Jane Doe" and one visible member named "Jane Doe" with a photo
- **WHEN** the event is read
- **THEN** that co-host has `match: { kind: "member", uid: <Jane's uid>, image: <photo URL> }`

#### Scenario: A matched member with no photo

- **GIVEN** an event with host "Jane Doe" and one visible member named "Jane Doe" with no photo
- **WHEN** the event is read
- **THEN** the host has `match: { kind: "member", uid: <Jane's uid>, image: null }`

#### Scenario: Old events and synced events

- **GIVEN** an event submitted before this change and an event synced from the PL events app, both with host "Protocol Labs"
- **WHEN** they are read
- **THEN** both hosts match the team, as a new event does

#### Scenario: An older client

- **WHEN** a client that does not know `match` reads the list or an event
- **THEN** `host.name`, `host.logo` and `coHosts[].name` are what they were before this change

### Requirement: A host matches one member or team by exact name

A host or co-host name SHALL match when, after trimming spaces and ignoring case, it equals the name of exactly one visible member or visible team, counted together. No match, or two or more (two members, two teams, or a member and a team), SHALL give `match: null`. There SHALL be no nickname, partial or fuzzy matching. An empty name SHALL give `match: null`.

#### Scenario: Spaces and case

- **GIVEN** a co-host named " protocol labs" and one team "Protocol Labs"
- **WHEN** the list is read
- **THEN** the co-host matches that team

#### Scenario: Two members share the name

- **GIVEN** an event with host "Alex Kim" and two visible members named "Alex Kim"
- **WHEN** the event is read
- **THEN** the host has `match: null` and keeps its name

#### Scenario: A member and a team share the name

- **GIVEN** an event with host "Filecoin" and both a visible member and a visible team named "Filecoin"
- **WHEN** the event is read
- **THEN** the host has `match: null`

#### Scenario: Nobody has the name

- **GIVEN** an event with host "PL" and no member or team named "PL"
- **WHEN** the event is read
- **THEN** the host has `match: null`

#### Scenario: A short name does not match a full name

- **GIVEN** an event with host "Anuj" and one member named "Anuj Example"
- **WHEN** the event is read
- **THEN** the host has `match: null`

### Requirement: Only visible members and teams match

A member SHALL be matched only when not deleted and their public profile is reachable (approved, or holding `member.profile.visible` and not rejected). A team SHALL be matched only when its status is not `INACTIVE` and its access level is not `L0`. Members and teams that fail these rules SHALL NOT match and SHALL NOT count toward two or more. The match SHALL be the same for every viewer, signed in or not.

#### Scenario: A deleted team with the same name

- **GIVEN** a live public team "Protocol Labs" and an `INACTIVE` team named "protocol labs"
- **WHEN** an event hosted by "Protocol Labs" is read
- **THEN** the host matches the live team

#### Scenario: An L0 team

- **GIVEN** the only team named "Stealth Co" has access level `L0`
- **WHEN** an event hosted by "Stealth Co" is read by a signed-in member
- **THEN** the host has `match: null`

#### Scenario: A rejected member

- **GIVEN** the only member named "Jane Doe" is rejected
- **WHEN** an event with co-host "Jane Doe" is read
- **THEN** the co-host has `match: null`

### Requirement: Host matching costs two queries per response

The list and the event read SHALL look up all host and co-host names of one response with at most one members query and one teams query, for any number of events and hosts. A response with no host names SHALL make neither query.

#### Scenario: A full page of events

- **GIVEN** a list page of 50 events with 120 host and co-host names in total
- **WHEN** the page is read
- **THEN** the names are looked up with one members query and one teams query
