## ADDED Requirements

### Requirement: The submit form can look up host suggestions

The system SHALL serve `GET /v1/irl/events/hosts?query=` to signed-in members (401 without a user token), not cached, with the normal rate limit, and answer 404 while `EVENTS_LOCAL_SUBMIT_ENABLED` is off. It SHALL return `{ items }`, at most 8 items, each `{ kind, uid, name, image, team }`: `kind` `member` or `team`, `image` the photo or logo URL or null, `team` the member's main team name or null, always null for a team.

#### Scenario: A member types part of a name

- **GIVEN** a visible member "Jane Doe" with a photo whose main team is "Protocol Labs"
- **WHEN** a signed-in member calls `GET /v1/irl/events/hosts?query=jane`
- **THEN** the items include `{ kind: "member", uid: <Jane's uid>, name: "Jane Doe", image: <photo URL>, team: "Protocol Labs" }`

#### Scenario: A team

- **GIVEN** a live public team "Protocol Labs" with a logo
- **WHEN** the form looks up "protoc"
- **THEN** the items include `{ kind: "team", uid: <team uid>, name: "Protocol Labs", image: <logo URL>, team: null }`

#### Scenario: Signed out or switched off

- **WHEN** the route is called without a user token, or while `EVENTS_LOCAL_SUBMIT_ENABLED` is off
- **THEN** the answer is 401, or 404

#### Scenario: The path next to an event uid

- **WHEN** `GET /v1/irl/events/hosts?query=ann` is called
- **THEN** the host suggestions answer it, not the event read by uid

### Requirement: The host suggestions query is checked

The query SHALL be trimmed. A missing or blank query SHALL be answered 400 "query is required". A query over 100 characters SHALL be answered 400. A query under 2 characters SHALL be answered 200 with `{ items: [] }` and no database query. Characters SHALL be counted as code points.

#### Scenario: One letter

- **WHEN** the form looks up " a "
- **THEN** the answer is `{ items: [] }` and the database is not read

#### Scenario: Blank or too long

- **WHEN** the query is only spaces, or 101 characters long
- **THEN** the answer is 400

### Requirement: Host suggestions are the members and teams a host name can match

Suggestions SHALL come from the members and teams the host match reads: members not deleted whose public profile is reachable, and teams whose status is not `INACTIVE` and whose access level is not `L0`. A suggestion's `team` SHALL be the name of the member's main team only when that team is one of these teams and the member's role in it is current: no end date, or an end date that has not passed.

#### Scenario: Hidden members and teams

- **GIVEN** a rejected member "Ann Rejected", a deleted member "Ann Deleted", an `INACTIVE` team "Ann Old" and an `L0` team "Ann Stealth"
- **WHEN** the form looks up "ann"
- **THEN** none of them is suggested

#### Scenario: A hidden main team

- **GIVEN** a visible member whose main team has access level `L0`
- **WHEN** the member is suggested
- **THEN** `team` is null

#### Scenario: An ended main role

- **GIVEN** a visible member whose main team role has an end date in the past
- **WHEN** the member is suggested
- **THEN** the suggestion's `team` is null

### Requirement: Host suggestions match the query as text

A name SHALL be suggested when it contains the query, ignoring case. `%`, `_` and `\` in the query SHALL match only themselves.

#### Scenario: Wildcard characters

- **GIVEN** a member "Jane_Doe", a member "Jane Doe" and a team "1000 Labs"
- **WHEN** the form looks up "e_d", then "100%"
- **THEN** "e_d" suggests only "Jane_Doe", and "100%" suggests nothing

#### Scenario: A trailing backslash

- **GIVEN** a member `Fab\Lab`
- **WHEN** the form looks up `ab\`
- **THEN** `Fab\Lab` is suggested and the request does not fail

### Requirement: Host suggestions are ranked

Names that start with the query SHALL come first, then names in which a word starts with the query, then the other names that contain it. Inside each group the order SHALL be A to Z ignoring case, members and teams mixed. Names that only contain the query SHALL NOT crowd out names ranked before them.

#### Scenario: Three groups

- **GIVEN** members "Annabel Zed", "Zoe Annan", "Joanna Lee" and teams "Annex Labs", "Big Annual Co"
- **WHEN** the form looks up "ann"
- **THEN** the order is "Annabel Zed", "Annex Labs", "Big Annual Co", "Zoe Annan", "Joanna Lee"

#### Scenario: Many earlier names

- **GIVEN** twelve members "Aaron Jo01" to "Aaron Jo12" and a member "John Smith"
- **WHEN** the form looks up "jo"
- **THEN** "John Smith" is first

### Requirement: A host suggestion links to itself when saved

Every suggestion SHALL be a name that, saved as a host or co-host, matches that same member or team under the host match rule. A member or team SHALL NOT be suggested when its name is shared by another visible member or team (ignoring case), or is stored with leading or trailing spaces. A hidden namesake SHALL NOT stop a suggestion.

#### Scenario: Two members with one name

- **GIVEN** two visible members "Alex Kim" and "alex kim", and a visible member "Alex Kimball"
- **WHEN** the form looks up "alex"
- **THEN** only "Alex Kimball" is suggested

#### Scenario: A member and a team with one name

- **GIVEN** a visible member and a live team both named "Filecoin"
- **WHEN** the form looks up "filecoin"
- **THEN** neither is suggested

#### Scenario: A deleted duplicate team

- **GIVEN** a live team "Protocol Labs" and an `INACTIVE` team "protocol labs"
- **WHEN** the form looks up "protocol"
- **THEN** the live team is suggested
