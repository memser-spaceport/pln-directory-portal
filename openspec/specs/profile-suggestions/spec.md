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

The member subtitle SHALL be `<role> · <team name>` of the main team, or of the oldest role when no visible team is the main one. When one part is missing it SHALL be the other part, and `""` when both are. The team subtitle SHALL be the short description as trimmed plain text, or `""`.

#### Scenario: A member with a role

- **GIVEN** a suggested member whose main team is Acme, with the role CTO
- **THEN** the item's `subtitle` is `CTO · Acme`

### Requirement: A profile that is not public gets an empty list

The system SHALL answer 200 with an empty list, and not an error, when the profile in the path is unknown, deleted or not public. A member profile is public when `GET /v1/members/:uid` answers a signed-out visitor. A team profile is public when its access level is not `L0` (null is public) and its status is not `INACTIVE`.

#### Scenario: A hidden or unknown profile

- **WHEN** suggestions are read for a pending, rejected, deleted or service-account member, an `L0` or `INACTIVE` team, or an unknown uid
- **THEN** the response is 200 with `items` empty

### Requirement: Members are ranked by shared focus areas, industry tags and role

The system SHALL score members with the recommendations engine of the recommendation emails: 5 points when their teams share a focus area with the profile's teams, 5 when they share an industry tag, and 5 when a role or role tag matches. A member with none of the three SHALL NOT be suggested. Office hours, join date, funding stage, technologies, keywords and shared events SHALL NOT count.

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

A member who shares a team with the profile's member SHALL NOT be suggested, whatever else they share.

#### Scenario: A teammate with matching tags

- **GIVEN** a member in the profile member's team, with the same role, focus areas and industry tags
- **THEN** that member is not in the list

### Requirement: Only teams shown on the member's profile count

Teams with status `INACTIVE` SHALL NOT count and SHALL NOT appear in a subtitle. `L0` teams that are not `INACTIVE` count, because `GET /v1/members/:uid` shows them.

#### Scenario: A member of a deleted team

- **GIVEN** a member whose only shared focus area comes from a team with status `INACTIVE`
- **THEN** that member is not in the list

### Requirement: Teams are ranked by shared focus areas, then shared industry tags

The system SHALL order teams by the number of distinct focus areas they share with the profile's team, then by the number of industry tags they share. A team that shares neither SHALL NOT be suggested. Shared investors SHALL NOT count: the only sources are confidential CRM data, which must not shape a public list.

#### Scenario: Focus areas before tags

- **GIVEN** one team that shares one focus area, and one that shares three industry tags and no focus area
- **THEN** the team with the shared focus area is listed first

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

The system SHALL cache the 10 best uids per profile for 6 hours, and SHALL read those profiles, with the rules above, on every request. The response itself SHALL NOT be cached. The candidate members SHALL be kept in the process for at most 5 minutes. When the cache cannot be read or written, the system SHALL still answer.

#### Scenario: A suggested member is hidden after the ranking

- **GIVEN** a cached ranking with a member who has been hidden or deleted since
- **WHEN** the suggestions are read again
- **THEN** that member is not in the list, and the next one in the ranking takes the place
