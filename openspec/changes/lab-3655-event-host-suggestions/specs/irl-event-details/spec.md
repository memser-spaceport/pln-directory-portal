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

Suggestions SHALL come from the members and teams the host match reads: members not deleted whose public profile is reachable, and teams whose status is not `INACTIVE` and whose access level is not `L0`. A suggestion's `team` SHALL be the name of the member's main team only when that team is one of these teams and the member's role in it is current: no end date, or an end date that has not passed. The events app's placeholder team (name "--") SHALL NOT be suggested and SHALL NOT be a suggestion's `team`.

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

### Requirement: Host suggestions include namesakes

Members and teams that share a name SHALL all be suggested, because a pick is saved by uid. A member's `team` SHALL tell namesakes apart. Equal names SHALL be ordered member before team, then by uid. A name stored with stray spaces SHALL be suggested as stored. Hidden members and teams SHALL NOT be suggested.

#### Scenario: Two members with one name

- **GIVEN** two visible members "Alex Kim" (main team "Team A") and "alex kim" (main team "Team B")
- **WHEN** the form looks up "alex"
- **THEN** both are suggested, each with its `team`

#### Scenario: A member and a team with one name

- **GIVEN** a visible member and a live team both named "Filecoin"
- **WHEN** the form looks up "filecoin"
- **THEN** both are suggested, the member first

#### Scenario: A deleted duplicate team

- **GIVEN** a live team "Protocol Labs" and an `INACTIVE` team "protocol labs"
- **WHEN** the form looks up "protocol"
- **THEN** only the live team is suggested

### Requirement: The event body takes the picked host and co-hosts

`POST` and `PATCH /v1/irl/events` and the partner routes SHALL take `hostLink` and `coHosts[].link`: `{ kind, uid }` with `kind` `member` or `team` and `uid` of 1 to 100 characters, or `null`, or missing. Any other value SHALL answer 400 (422 on the partner routes). The link SHALL be stored privately, never in `additionalInfo`.

#### Scenario: A pick is sent

- **WHEN** a member submits an event with host "Alex Kim" and `hostLink: { kind: "member", uid: <uid> }`
- **THEN** the event is saved with that link for that host name

#### Scenario: Another kind

- **WHEN** the body has `hostLink: { kind: "person", uid: "m-1" }`
- **THEN** the answer is 400 and nothing is stored

### Requirement: A sent host link is saved only for its own name

A sent link SHALL be saved only when its member or team is visible (the host match rules) and either its directory name equals the row's name, trimmed and ignoring case, or the event already has this name with this link. Otherwise the link SHALL be dropped with no error and the name saved alone. `null` SHALL clear the link.

#### Scenario: Someone else on the name

- **GIVEN** a visible member "Jane Doe"
- **WHEN** an event is saved with host "Protocol Labs" and Jane's uid as `hostLink`
- **THEN** no link is saved, and the host matches by name

#### Scenario: A hidden member

- **WHEN** an event is saved with a `hostLink` to a rejected, deleted or `L0`, `INACTIVE` or unknown member or team
- **THEN** no link is saved

#### Scenario: A member renamed since the pick

- **GIVEN** an event whose host "Jane Maiden" is linked to Jane, who is now named "Jane Married"
- **WHEN** the edit form sends host "Jane Maiden" with Jane's link
- **THEN** the link is kept, and another event cannot save that name with that link

### Requirement: An edit keeps a saved host link while the name stays

An edit with no `hostLink` SHALL keep the saved host link while the host name stays the same, trimmed and ignoring case, and SHALL drop it when the name changes. A co-host row sent with no `link` SHALL keep the saved link only when exactly one saved co-host row has that name, trimmed and ignoring case; otherwise it SHALL have none. The place of a row SHALL NOT decide which saved link it gets. Known limit: a co-host row whose link is dropped because two or more saved rows share its name falls back to the name rule; a real fix needs row ids. This SHALL hold for every write path: member, admin, partner key and MCP.

#### Scenario: An admin edit from the back office

- **GIVEN** an event with host "Alex Kim" linked to one of two members of that name
- **WHEN** a directory admin saves the event with host "alex kim" and no `hostLink`
- **THEN** the link stays

#### Scenario: The host changes

- **GIVEN** an event with host "Alex Kim" and a saved link
- **WHEN** the host is changed to "Jane Doe" with no `hostLink`
- **THEN** the link is gone and "Jane Doe" matches by name

#### Scenario: A namesake co-host is removed

- **GIVEN** an event with two co-hosts "Alex Kim", each linked to another member
- **WHEN** it is saved with one co-host "Alex Kim" and no `link`
- **THEN** that co-host has no saved link

### Requirement: A saved host link comes before the name

A host or co-host with a saved link SHALL match its member or team while that one is visible, whatever the name rule gives, and SHALL match nobody while it is hidden or deleted, with no fallback to the name. A saved host link SHALL apply only while the host name is the name it was saved for. Rows with no link SHALL use the name rule. Old events SHALL NOT be given links.

#### Scenario: A picked namesake

- **GIVEN** two visible members "Alex Kim" and an event whose host "Alex Kim" is linked to one of them
- **WHEN** the list or the event is read
- **THEN** the host matches the linked member

#### Scenario: The linked member is deleted

- **GIVEN** an event whose co-host "Jane Doe" is linked to a member who is deleted later, and another visible "Jane Doe"
- **WHEN** the event is read
- **THEN** that co-host has `match: null` and `link: null`

### Requirement: The event read returns visible saved host links

`GET /v1/irl/events/:uid` SHALL give `details.host` and each `details.coHosts` item a `link`: the saved `{ kind, uid }` while that member or team is visible, else `null`. The submitter and a directory admin SHALL also get `hostLink` and a `link` on each `coHosts` item, with the same rule. The list SHALL return no `link`. A hidden member's or team's uid SHALL NOT be returned. The partner curation list and get SHALL give each co-host as `{ name, email }`, with no `link`.

#### Scenario: The edit form

- **GIVEN** an event with a host and a co-host picked from suggestions
- **WHEN** its submitter reads it
- **THEN** the read has `hostLink` and the co-host's `link`, and the form can send them back

## MODIFIED Requirements

### Requirement: A host matches one member or team by exact name

A host or co-host with no saved link (LAB-3655) SHALL match by name when, after trimming spaces and ignoring case, it equals the name of exactly one visible member or visible team, counted together. No match, or two or more (two members, two teams, or a member and a team), SHALL give `match: null`. There SHALL be no nickname, partial or fuzzy matching. An empty name SHALL give `match: null`.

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
