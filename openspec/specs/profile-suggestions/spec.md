# profile-suggestions Specification

## Purpose

The suggested members on a member profile and the suggested teams on a team profile (LAB-3730). They link public profiles to each other for visitors and crawlers, so the list is the same for every visitor and depends on public data only.

The frontend reads them while it renders the profile page on the server.

## Requirements

### Requirement: Two public reads return up to 3 suggestions

The system SHALL serve `GET /v1/members/:uid/suggestions` and `GET /v1/teams/:uid/suggestions` without authentication. Both SHALL answer 200 with `{ items: [{ uid, name, image, subtitle }] }`: 0 to 3 items, best first. `image` SHALL be the URL of the photo or logo, or null. The answer SHALL be the same for every visitor.

#### Scenario: Nothing qualifies

- **GIVEN** a profile that shares nothing with any other public profile
- **THEN** the response is 200 with `items` empty

### Requirement: The subtitle is one line of plain text

The member subtitle SHALL be `<role> · <team name>` of the main team, or of the oldest role when no team that may be named is the main one. An `L0` or `INACTIVE` team SHALL NOT be named, as in `GET /v1/members`. When all of the member's teams that are not `INACTIVE` are `L0`, the subtitle SHALL be the role only. When one part is missing it SHALL be the other part, and `""` when both are. The team subtitle SHALL be the short description as trimmed plain text, or `""`.

#### Scenario: A member with a role

- **GIVEN** a suggested member whose main team is Acme, with the role CTO
- **THEN** the item's `subtitle` is `CTO · Acme`

#### Scenario: A main team that is L0

- **GIVEN** a suggested member who is CEO of an `L0` main team and Advisor of Acme, which is public
- **THEN** the item's `subtitle` is `Advisor · Acme`

#### Scenario: Only an L0 team

- **GIVEN** a suggested member whose only team is `L0`, with the role CEO
- **THEN** the item's `subtitle` is `CEO`

### Requirement: A profile that is not public gets an empty list

The system SHALL answer 200 with an empty list, and not an error, when the profile in the path is unknown, deleted or not public. A member profile is public when `GET /v1/members/:uid` answers a signed-out visitor. A team profile is public when its access level is not `L0` (null is public) and its status is not `INACTIVE`.

#### Scenario: A hidden or unknown profile

- **WHEN** suggestions are read for a pending, rejected, deleted or service-account member, an `L0` or `INACTIVE` team, or an unknown uid
- **THEN** the response is 200 with `items` empty

### Requirement: Members are ranked by shared focus areas, industry tags and role

The system SHALL score members as the recommendations engine of the recommendation emails does: 5 points when their teams share a focus area with the profile's teams, 5 when they share an industry tag, and 5 when a role or role tag matches. A member with none of the three SHALL NOT be suggested. Office hours, join date, funding stage, technologies, keywords and shared events SHALL NOT count.

#### Scenario: More in common comes first

- **GIVEN** one member whose team shares a focus area and an industry tag with the profile's team, and one whose team shares only the focus area
- **THEN** the first one is listed before the second

#### Scenario: Office hours and a new join date

- **GIVEN** two members with the same score, one of whom has office hours or joined this month
- **THEN** their order is the same as without the office hours or the join date

### Requirement: Private signals do not shape the member list

Notification settings, office hours bookings and event attendance SHALL NOT be read and SHALL NOT change the list.

#### Scenario: Email settings and bookings

- **GIVEN** a member who turned recommendation emails off, or who booked office hours with the profile's member
- **THEN** the list is the same as without those settings and bookings

### Requirement: Teammates are not suggested

A member who has a role in one of the current teams of the profile's member SHALL NOT be suggested, whatever else they share. Teams with status `INACTIVE` do not count here. The system SHALL check this on every request, not only when it ranks.

#### Scenario: A teammate with matching tags

- **GIVEN** a member in the profile member's team, with the same role, focus areas and industry tags
- **THEN** that member is not in the list

#### Scenario: A suggested member joins the team

- **GIVEN** a suggested member who has joined a team of the profile's member since the ranking
- **WHEN** the suggestions are read again
- **THEN** that member is not in the list

### Requirement: Only teams shown on the member's profile count

Teams with status `INACTIVE` SHALL NOT count and SHALL NOT appear in a subtitle. `L0` teams that are not `INACTIVE` count for the score, because `GET /v1/members/:uid` shows them, but are not named in a subtitle.

#### Scenario: A member of a deleted team

- **GIVEN** a member whose only shared focus area comes from a team with status `INACTIVE`
- **THEN** that member is not in the list

### Requirement: Teams are ranked by overlap of focus areas, then of industry tags

The system SHALL order teams by the overlap of their distinct focus areas with those of the profile's team, then by the overlap of their industry tags. Overlap is the number both teams have, divided by the number of different ones either has, and 0 when neither has any. A focus area SHALL count once, whatever its ancestors. Equal overlaps SHALL tie. A team that shares no area and no tag SHALL NOT be suggested.

#### Scenario: Focus areas before tags

- **GIVEN** one team that shares one focus area, and one that shares three industry tags and no focus area
- **THEN** the team with the shared focus area is listed first

#### Scenario: A team that ticks many focus areas

- **GIVEN** a profile's team with two focus areas, a team with exactly one of them, and a team with both of them and nine others
- **THEN** the team with the one area is listed first, because it shares 1 of 2 areas and the other shares 2 of 11

#### Scenario: Tags decide between equal area overlaps

- **GIVEN** two teams with the same overlap of focus areas, one of which has a larger overlap of industry tags
- **THEN** that team is listed first

### Requirement: Shared investors do not count

Shared investors SHALL NOT count for suggested teams. The only sources are confidential CRM data, which must not shape a public list.

#### Scenario: Two teams with the same investor

- **GIVEN** a team that shares an investor with the profile's team, and no focus area or industry tag
- **THEN** that team is not in the list

### Requirement: Ties have a fixed order that differs per profile

Equal scores SHALL be ordered by a hash of the profile's uid and the candidate's uid, then by the candidate's uid. The order SHALL be the same between requests and processes. It SHALL differ between profiles, so that the same few candidates are not linked from every profile they tie on.

#### Scenario: Two profiles with the same candidates

- **GIVEN** two profiles for which the same members have the same score
- **THEN** each profile lists them in the same order on every request
- **AND** the two profiles list them in different orders

### Requirement: Only public profiles are suggested

A suggested member SHALL be in the member crawl index (`member-crawl-index`: approved, verified, no service account, a photo or bio text) and not deleted. A suggested team SHALL be in the team crawl index (`team-public-visibility`: access level not `L0`, null included, and status not `INACTIVE`). The list SHALL NOT contain the profile itself or a duplicate.

#### Scenario: A member with no photo and no bio

- **GIVEN** a matching member with no photo and no bio text
- **THEN** that member is not in the list

#### Scenario: A team with no access level

- **GIVEN** a matching active team whose access level is null
- **THEN** that team can be in the list

### Requirement: The ranking is cached, the profiles are read live

The system SHALL cache the 10 best uids per profile for 6 hours, and SHALL read those profiles, with the rules above, on every request. The response itself SHALL NOT be cached. The candidate members SHALL be kept in the process for at most 5 minutes. When the cache fails or does not answer, the system SHALL still answer: it SHALL wait at most 200 ms for a cached ranking, and SHALL NOT wait for a ranking to be stored.

#### Scenario: A suggested member is hidden after the ranking

- **GIVEN** a cached ranking with a member who has been hidden or deleted since
- **WHEN** the suggestions are read again
- **THEN** that member is not in the list, and the next one in the ranking takes the place

#### Scenario: The cache does not answer

- **GIVEN** a cache that neither answers nor fails
- **WHEN** suggestions are read
- **THEN** the system ranks after 200 ms and answers

#### Scenario: Many rankings at once

- **GIVEN** the candidate members are loaded
- **WHEN** many member profiles without a cached ranking are read at once
- **THEN** no title of a candidate is normalised again, so that ranking does not hold up other requests

#### Scenario: A deploy that changes a ranking rule

- **GIVEN** rankings cached before the rule changed
- **WHEN** the new version is deployed
- **THEN** it does not use them

### Requirement: A known ranking is not made again

Requests for the same profile at the same time SHALL share one cache read and one ranking. A process SHALL keep a ranking for at most 1 minute, less than the candidate members, and at most 1000 of them, dropping the oldest first. A failed ranking SHALL NOT be kept. When the 200 ms are over, the system SHALL read what has already arrived before it gives up on the cache.

#### Scenario: Two first reads at once

- **GIVEN** a profile without a cached ranking
- **WHEN** its suggestions are read twice at the same time
- **THEN** the system ranks once and both answers are the same

#### Scenario: The cached ranking arrives while the process is busy

- **GIVEN** a cached ranking, and a process that is busy for longer than 200 ms after it asked for it
- **WHEN** the process is free again
- **THEN** it uses that ranking and does not rank

#### Scenario: The cache is cleared

- **GIVEN** a ranking this process has kept for less than 1 minute
- **WHEN** the cache is cleared after a member or team edit
- **THEN** the process stops using that ranking within 1 minute
- **AND** hidden profiles and new teammates are left out at once, as they are checked on every request

### Requirement: Cache failures are logged at most once a minute

A process SHALL log a failed cache read at most once a minute, and a failed cache write at most once a minute. The next line SHALL say how many failures were left out since the last one.

#### Scenario: The cache fails under load

- **GIVEN** a cache that fails for 60 reads within one minute
- **THEN** the system logs one line for them
- **AND** the first line after that minute says that 59 more failed
