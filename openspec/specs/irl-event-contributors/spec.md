# irl-event-contributors Specification

## Purpose

The people and teams that hosted, spoke at or sponsored an IRL event at any time, with their counts, focus areas, regions and last event, for the Event contributors page (`GET /v1/irl/contributors`, LAB-3645). The older `GET /v1/irl/events/contributors` and `GET /v1/irl/guests` are not part of it.

## Requirements

### Requirement: The contributors list is public and complete

The system SHALL serve `GET /v1/irl/contributors` without authentication and without caching. A signed-in viewer SHALL get the same response. It SHALL return `{ windowStart, people, teams }`, where `windowStart` is `null` (all time: there is no date window), with every contributor in one response and no paging.

#### Scenario: A signed-out visitor opens the page

- **WHEN** `GET /v1/irl/contributors` is called without a user token
- **THEN** the response is 200 with `windowStart`, `people` and `teams`

### Requirement: A contributor has a role mark on a visible event

A guest row SHALL count when it has `isHost`, `isSpeaker` or `isSponsor` and its event is approved and not deleted, whatever its date (past and coming events). A gathering-level row (`eventUid` null) SHALL count when its gathering has such an event. A row with no mark SHALL NOT count.

#### Scenario: An old event

- **GIVEN** host rows on events that started 5 years ago and start next month
- **WHEN** the list is read
- **THEN** both events count

#### Scenario: A deleted or unapproved event

- **GIVEN** a speaker row on a deleted event and one on an event waiting for approval
- **WHEN** the list is read
- **THEN** neither row counts

#### Scenario: A gathering with no visible event

- **GIVEN** a gathering-level host row at a gathering whose events are all deleted or waiting for approval
- **WHEN** the list is read
- **THEN** the row does not count

### Requirement: Who is listed

`people` SHALL hold the members of counted rows whose public profile is reachable (`directoryVisibleMemberWhere`: approved, or holding `member.profile.visible` and not rejected) and who are not deleted. `teams` SHALL hold the rows' teams (`teamUid`) that a signed-out visitor can open: status not `INACTIVE`, access level not `L0`, and not the events placeholder team; a hidden member's rows still count for the team. Items SHALL hold no contact data.

#### Scenario: Hidden members and teams

- **GIVEN** counted rows of a rejected member, a deleted member, an `L0` team and an `INACTIVE` team
- **WHEN** the list is read
- **THEN** none of them is listed

#### Scenario: Pending members

- **GIVEN** counted rows of an approved member, a pending member, and a pending member with `member.profile.visible`
- **WHEN** the list is read
- **THEN** `people` lists the approved member and the pending member with `member.profile.visible`

#### Scenario: A hidden member's team

- **GIVEN** a speaker row with a team, of a pending member without `member.profile.visible`
- **WHEN** the list is read
- **THEN** the member is not in `people` and the team has `spoke` 1

### Requirement: Counts are distinct contributions

For each contributor, `hosted`, `spoke` and `sponsored` SHALL be the number of distinct units with that mark and `events` the number of distinct units with any mark. A unit is an event (event-level rows) or a gathering (gathering-level rows). A gathering unit SHALL count for a role only when the contributor has no event-level row with that role at a visible event of that gathering, and SHALL add to `events` only when they have no event-level row there at all.

#### Scenario: Two rows on one event

- **GIVEN** a member with a host row and a host and speaker row on the same event
- **WHEN** the list is read
- **THEN** the member has `hosted` 1, `spoke` 1 and `events` 1

#### Scenario: A gathering row alone

- **GIVEN** a member whose only row is a gathering-level host row at a gathering with visible events
- **WHEN** the list is read
- **THEN** the member has `hosted` 1 and `events` 1

#### Scenario: A gathering row and an event row with the same role

- **GIVEN** a gathering-level host row and a host row on an event of that gathering
- **WHEN** the list is read
- **THEN** the member has `hosted` 1 and `events` 1

#### Scenario: A gathering row and an event row with another role

- **GIVEN** a gathering-level host row and a speaker row on an event of that gathering
- **WHEN** the list is read
- **THEN** the member has `hosted` 1, `spoke` 1 and `events` 1

### Requirement: Focus areas, regions and the last event come from the counted events

The events of a contributor SHALL be the events of their counted event units plus the visible events of each gathering unit that counts for a role, except the catch-all gathering `Others` (name trimmed, any case). `focusAreas` SHALL be the focus area codes of those events, sorted, without repeats. An event's codes SHALL be the codes `FA1` to `FA4` found in its tags (case and spaces ignored). Only when the event has none of them, its codes SHALL come from its topic tags through this table, and only for this list (the events lists, event cards, tools and calendars read the real `FA1` to `FA4` tags only). A topic tag SHALL match when the whole tag equals a keyword (case and spaces ignored), never a part of it. Every other tag SHALL give no code. `lastEvent` SHALL be the one with the latest start that is not after now, else the earliest coming one. The table is:

| Code | Topic tags |
| ---- | ---------- |
| `FA1` | `privacy`, `digital identity` |
| `FA2` | `governance`, `defi`, `public goods funding`, `capital` |
| `FA3` | `ai`, `defai` |
| `FA4` | `neurotech` |

#### Scenario: Focus codes in mixed case

- **GIVEN** an event tagged `fa4 `, `Fa1` and `AI`
- **WHEN** its contributor is listed
- **THEN** `focusAreas` is `["FA1", "FA4"]`

#### Scenario: A topic tag on a past event with no focus code

- **GIVEN** a past event tagged `AI` and `Crypto`, hosted by a member and by a team
- **WHEN** the list is read
- **THEN** `focusAreas` is `["FA3"]` for the member and for the team

#### Scenario: Focus codes win over topic tags

- **GIVEN** an event tagged `FA2` and `ai`
- **WHEN** its contributor is listed
- **THEN** `focusAreas` is `["FA2"]`

#### Scenario: Topic tags from several areas

- **GIVEN** an event with no focus code, tagged ` DeFi `, `privacy`, `neurotech` and `defai`
- **WHEN** its contributor is listed
- **THEN** `focusAreas` is `["FA1", "FA2", "FA3", "FA4"]`

#### Scenario: A tag that is not in the table

- **GIVEN** an event with no focus code, tagged `crypto`, `web3` and `ai agents`
- **WHEN** its contributor is listed
- **THEN** `focusAreas` is empty

#### Scenario: A row on the catch-all gathering

- **GIVEN** a member whose only row is a gathering-level sponsor row on the `Others` gathering, which has visible events
- **WHEN** the list is read
- **THEN** the member has `sponsored` 1 and `events` 1, no focus areas, no regions and no `lastEvent`

#### Scenario: Only coming events

- **GIVEN** a member whose counted events all start next year
- **WHEN** the list is read
- **THEN** `lastEvent` is the earliest of them

### Requirement: An event's region is the continent of its country

Each event SHALL have one of `Europe`, `North America`, `Asia-Pacific`, `Latin America`, `Africa & Middle East`, or none. A virtual event has none. The country SHALL be the first known place among the venue address parts read from the end, the gathering's country, then the gathering's name parts. The country and name of the catch-all gathering `Others` SHALL NOT count: only the venue does. The Middle East SHALL go to Africa & Middle East, Mexico, Central and South America and the Caribbean to Latin America, Asia and Oceania to Asia-Pacific.

#### Scenario: The venue wins over the gathering

- **GIVEN** an event at a venue in Kyiv, Ukraine, in a gathering whose country is United States
- **WHEN** its region is read
- **THEN** the region is `Europe`

#### Scenario: The catch-all gathering with no usable venue

- **GIVEN** an in-person event on the `Others` gathering, whose country is United States, with no venue address that names a known place
- **WHEN** its region is read
- **THEN** it adds no region

#### Scenario: An unknown place

- **GIVEN** an in-person event whose venue and gathering name no known country
- **WHEN** its region is read
- **THEN** it adds no region

### Requirement: The card fields and the order

A person SHALL have `uid`, `name`, `image`, `city` (member location city), and `role` and `team` from their main team, else their oldest role, among teams that open, never the events placeholder team. A team SHALL have `uid`, `name`, `logo` and `city` (its HQ before the first comma). Both lists SHALL be sorted by `events`, most first, then by name.

#### Scenario: The main team cannot be opened

- **GIVEN** a member whose main team is `L0` and who has two other roles
- **WHEN** they are listed
- **THEN** `team` is the team of their oldest other role
