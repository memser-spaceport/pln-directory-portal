# irl-event-attendance Specification

## Purpose

How a member marks and unmarks that they are going to one IRL event, whether that attendance shows on their profile, and who is listed as going to one event.

## Requirements

### Requirement: Going to one event creates one guest row

The system SHALL treat `POST /v1/irl/locations/:uid/guests` with `events: [{ uid }]` as attendance for that event only. It SHALL create one guest row for that event and SHALL NOT change or delete the caller's other guest rows. Writes SHALL keep needing `irlg.going.write` or directory admin.

#### Scenario: A member says they are going to a second event

- **GIVEN** a member who is already going to event A at a gathering
- **WHEN** they post `events: [{ uid: B }]` for event B at the same gathering
- **THEN** they have guest rows for both A and B

#### Scenario: Going twice to the same event is refused

- **GIVEN** a member who is already going to event A
- **WHEN** they post `events: [{ uid: A }]` again
- **THEN** the response is 409 and no row is added

#### Scenario: A member without the write permission is refused

- **GIVEN** a signed-in member who has neither `irlg.going.write` nor directory admin
- **WHEN** they post a guest for an event
- **THEN** the response is 403

### Requirement: Show on my profile is stored per guest row

Each guest row SHALL carry `showOnProfile`, true by default. Guest create SHALL accept an optional boolean `showOnProfile` and apply it to every row it creates. Existing rows SHALL read as `true`.

#### Scenario: Going with the box unticked

- **WHEN** a member posts `events: [{ uid: A }]` with `showOnProfile: false`
- **THEN** their row for A has `showOnProfile` false

#### Scenario: Going without the field

- **WHEN** a member posts a guest without `showOnProfile`
- **THEN** the created rows have `showOnProfile` true

### Requirement: A member toggles show on my profile for their own event

The system SHALL serve `PATCH /v1/irl/events/:uid/me` with body `{ showOnProfile: boolean }` for a signed-in member. It SHALL update only the caller's own guest row for that event and return `{ eventUid, showOnProfile }`. It SHALL return 404 when the caller has no guest row for the event and 400 when the body is invalid.

#### Scenario: The owner hides an event

- **GIVEN** a member going to event A with `showOnProfile` true
- **WHEN** they call `PATCH /v1/irl/events/A/me` with `{ "showOnProfile": false }`
- **THEN** their row for A has `showOnProfile` false

#### Scenario: A member who is not going cannot toggle

- **GIVEN** a member with no guest row for event A
- **WHEN** they call `PATCH /v1/irl/events/A/me`
- **THEN** the response is 404

### Requirement: A member updates their plans at a gathering in place

The system SHALL serve `PATCH /v1/irl/locations/:uid/guests/me` for a member with `irlg.going.write` or directory admin. Shared details SHALL be written to all the caller's rows at that gathering, and each `events[]` entry SHALL update the roles on the caller's row for that event. It SHALL NOT create or delete rows, nor change `showOnProfile`.

#### Scenario: A member becomes a speaker at an event they are going to

- **GIVEN** a member going to events A and B at a gathering, with A hidden from their profile
- **WHEN** they call `PATCH /v1/irl/locations/<gathering>/guests/me` with `events: [{ uid: A, isSpeaker: true }]` and `topics: ["AI"]`
- **THEN** their row for A has `isSpeaker` true and still has `showOnProfile` false
- **AND** their rows for A and B both have topics `["AI"]`

#### Scenario: Plans cannot add an event

- **GIVEN** a member going to event A only
- **WHEN** they call the route with `events: [{ uid: B }]`
- **THEN** the response is 400 and no row is created

#### Scenario: A member with no rows at the gathering

- **GIVEN** a member with no guest rows at a gathering
- **WHEN** they call the route for that gathering
- **THEN** the response is 404

### Requirement: Not going removes one event only

`POST /v1/irl/locations/:uid/events/guests` SHALL take `{ membersAndEvents: [{ memberUid, events: string[] }] }` and validate it at the boundary. A non-empty `events` SHALL delete only those event rows for that member at that gathering. An empty `events` array SHALL keep its current meaning (all the member's rows at that gathering). An entry without an `events` array SHALL be rejected with 400, and nothing SHALL be deleted. Non-admins SHALL only delete their own rows.

#### Scenario: Not going to one of two events

- **GIVEN** a member going to events A and B at a gathering
- **WHEN** they post `{ membersAndEvents: [{ memberUid: <self>, events: [A] }] }`
- **THEN** their row for A is deleted
- **AND** their row for B remains

#### Scenario: A body without events is refused

- **GIVEN** a member going to events A and B
- **WHEN** they post `{ membersAndEvents: [{ memberUid: <self>, eventUid: "A" }] }`
- **THEN** the response is 400
- **AND** both rows remain

#### Scenario: Deleting another member's row is refused for non-admins

- **WHEN** a non-admin posts an entry whose `memberUid` is another member
- **THEN** the response is 403

### Requirement: A member with no team can save attendance

Guest create SHALL store an empty or missing `teamUid` as no team (`null`) instead of failing. A non-empty `teamUid` SHALL still have to be a team the member belongs to, unless the caller is an admin.

#### Scenario: Going without a team

- **GIVEN** a member who belongs to no team
- **WHEN** they post a guest for event A with `teamUid: ""`
- **THEN** the row is created with no team

### Requirement: The attendee list for one event is strict

`GET /v1/irl/locations/:uid/guests` SHALL accept an optional `eventUid` query parameter. With it, the list SHALL contain only guests with a row for that event, leaving out gathering-level guests and guests of other events. Search, pagination, sorting and the existing viewer rules SHALL still apply, and guests whose `showOnProfile` is false SHALL be included. Without `eventUid` the endpoint SHALL behave as before.

#### Scenario: Gathering-level guests are left out

- **GIVEN** member M1 going to event A, and member M2 going to the gathering with no event
- **WHEN** the list is requested with `eventUid=A`
- **THEN** it contains M1
- **AND** it does not contain M2

#### Scenario: Hidden-from-profile attendance still counts as going

- **GIVEN** member M1 going to event A with `showOnProfile` false
- **WHEN** the list is requested with `eventUid=A`
- **THEN** it contains M1

#### Scenario: Invite-only event for a signed-out viewer

- **GIVEN** an `INVITE_ONLY` event A
- **WHEN** a signed-out viewer requests the list with `eventUid=A`
- **THEN** the list is empty

### Requirement: Member hosts are linked to the event when it is saved

Each create and edit of an event through the LabOS write path (submit form, MCP, partner key) SHALL link each host and co-host that the event read matches to a member (by saved link, email or name, in that order): `HOST` for the host, `CO_HOST` for a co-host. A row that matches a team, nobody, or two or more members or teams SHALL link nobody. An edit SHALL drop the links of matches that are gone.

#### Scenario: Spaces and case in a host name

- **GIVEN** one visible member "Jane Doe"
- **WHEN** a member submits an event with host " jane DOE "
- **THEN** the event links Jane as `HOST`

#### Scenario: A team host

- **GIVEN** one live public team "Protocol Labs"
- **WHEN** an event with host "Protocol Labs" is saved
- **THEN** no member and no team is linked for that host

#### Scenario: A name shared by a member and a team

- **GIVEN** a visible member and a visible team both named "Filecoin"
- **WHEN** an event with co-host "Filecoin" is saved
- **THEN** nobody is linked for that co-host

#### Scenario: The host changes

- **GIVEN** an approved event with host "Jane Doe" (one member) and Jane going as host
- **WHEN** the submitter changes the host to "John Roe" (one member)
- **THEN** John is linked as `HOST` and going, and Jane's host link and guest row are gone

### Requirement: A backfill links the hosts of events saved before host links

A service route, `POST v1/service/irl/events/host-links/backfill` with service auth, SHALL run the host link and named guest sync of a save on each event that is approved, not deleted, has a gathering and has not ended (only the sent `eventUids` among them, when sent), one event per transaction, whatever wrote the event. Events outside that scope SHALL NOT change. The route SHALL send no email.

#### Scenario: An event approved before host links

- **GIVEN** an approved event that has not ended, with host "Jane Doe" (one member), no host link and no guest row
- **WHEN** the backfill runs with `dryRun: false`
- **THEN** Jane is linked as `HOST` and going with the host flag

#### Scenario: Events out of scope

- **GIVEN** events with host "Jane Doe" (one member) that are deleted, not approved, have no gathering, or ended before the run
- **WHEN** the backfill runs with `dryRun: false`
- **THEN** none of them gets a link or a guest row

#### Scenario: A team host or a name that matches nobody

- **WHEN** the backfill runs on an event whose host is the team "Protocol Labs", or a name no member has
- **THEN** nothing changes for that event

#### Scenario: A saved link, "not going" and a member's own row

- **GIVEN** an event whose host has a saved link, and an event whose host Jane said "not going", and an event whose host Jane has her own going row
- **WHEN** the backfill runs with `dryRun: false`
- **THEN** the saved link decides the linked member, Jane who said "not going" is linked but gets no guest row, and Jane's own row stays the same row, not linked, with the host flag

#### Scenario: Not service auth or a bad body

- **WHEN** the route is called without the service secret, or with an unknown key, an empty `eventUids` or a uid that is not a string
- **THEN** it answers 401 for the missing secret and 400 for the bad body, and runs nothing

### Requirement: The host links backfill is a dry run by default and reports its changes

The backfill SHALL be a dry run unless `dryRun` is `false`. A dry run SHALL write nothing and report the counts a write run then makes. The response SHALL count links and guest rows added and removed and guest rows updated, in total and for each changed event (at most 200 listed). A failing event SHALL be logged and listed in `errors`, and the run SHALL go on. A second write run SHALL report no change. A backfill run, and a save that does not send `associations`, SHALL NOT write a named member's guest row that already has the right flags, link and gathering, so its `updatedAt` stays. A save that sends `associations` replaces the sent links, so it may create the guest rows of those links again.

#### Scenario: A dry run, then a write run

- **WHEN** the backfill runs with an empty body, then with `dryRun: false`
- **THEN** the first run changes no row, and both report the same counts and the same changed events

#### Scenario: A second write run

- **WHEN** the backfill runs with `dryRun: false` twice
- **THEN** the second run reports `changedEvents` 0 and changes no row, `updatedAt` included

#### Scenario: One event fails

- **WHEN** one event in scope fails during a run
- **THEN** it is listed in `errors` with its message, and the other events are still backfilled

### Requirement: A member host is going when the event is approved

A linked member host or co-host SHALL be marked as going, with the host flag, while the event is approved, not deleted and has a gathering, as other named members are. The submitter SHALL NOT be marked unless they are a host. A team host SHALL mark no member of the team and no team lead. A virtual event, and an event with no city, SHALL use the shared `Online` gathering, so its linked member host SHALL be marked as going there.

#### Scenario: Approving an event with a member host

- **GIVEN** a pending event submitted by member S with host "Jane Doe" (one member, not S)
- **WHEN** a directory admin approves it
- **THEN** Jane is in the going list with the host flag and the going count goes up by one
- **AND** S is not marked as going

#### Scenario: A co-host

- **WHEN** an event whose co-host "Jane Doe" matches one member is approved
- **THEN** Jane is going with the host flag

#### Scenario: A team host

- **WHEN** an event whose host is the team "Protocol Labs" is approved
- **THEN** no member of the team and no team lead is marked as going

#### Scenario: A virtual event or an event with no city

- **WHEN** a virtual event with host "Jane Doe" (one member), or an in-person event with no city and that host, is approved
- **THEN** Jane is going with the host flag on the shared `Online` gathering, the same gathering for every such event

#### Scenario: The event is rejected or deleted

- **GIVEN** an approved event with Jane going as linked host
- **WHEN** a directory admin rejects or deletes it
- **THEN** Jane is no longer in the going list

### Requirement: Sent associations combine with host links

Links sent in the body's `associations` SHALL be stored as before, and an edit that sends `associations` SHALL replace only the sent links. Host links SHALL be added beside them. A host link with the same role and member as a sent link SHALL NOT be stored twice. An edit without `associations` SHALL keep the sent links and work out the host links again from the saved names.

#### Scenario: MCP sends a speaker and names a host

- **GIVEN** one visible member "Jane Doe" and member X
- **WHEN** an event is created with `associations: [{ role: SPEAKER, memberUid: X }]` and host "Jane Doe"
- **THEN** the event links X as `SPEAKER` and Jane as `HOST`

#### Scenario: The same link sent and derived

- **WHEN** an event is created with `associations: [{ role: HOST, memberUid: <Jane> }]` and host "Jane Doe"
- **THEN** the event has one `HOST` link to Jane

#### Scenario: An edit without associations

- **GIVEN** an event with a sent `SPEAKER` link to X and a host link to Jane
- **WHEN** the submitter edits only the description
- **THEN** both links remain, and Jane's guest row keeps its creation time

### Requirement: A read sent back keeps host links

The `associations` in the event editor fields and in the curation API SHALL list only the sent links, not the host links. An edit that sends a link with the same role and member as a stored host link SHALL NOT store it as a sent link: the host link and the member's guest row stay.

#### Scenario: A client sends its read back

- **GIVEN** an event with host "Jane Doe" (one member), Jane going as linked host, and a sent `SPEAKER` link to X
- **WHEN** a partner reads the event through the curation API and sends the `associations` it read back
- **THEN** the read lists only the `SPEAKER` link to X
- **AND** Jane's host link stays a host link and her guest row keeps its uid and creation time
- **AND** after a later edit changes the host to "John Roe", Jane is no longer linked or going

### Requirement: A member's own going row stays theirs

When a member the event names (by a host link or a sent link) already has their own guest row for the event (they said "I'm going" themselves), the system SHALL set only the role flags on that row and SHALL NOT link it to the association. When an edit stops naming that member, the system SHALL keep the row and set its role flags to false. Rejecting or deleting the event SHALL leave that row. An edit SHALL NOT change the flags of a member it did not name before or after.

#### Scenario: Named, then not named

- **GIVEN** an approved event and Jane, who said "I'm going" to it
- **WHEN** the submitter sets the host to "Jane Doe" (one member)
- **THEN** Jane's row is the same row, with the host flag
- **AND** after the submitter changes the host to "John Roe", Jane is still going, with no host flag, and John is going as host

#### Scenario: The event is rejected

- **GIVEN** an approved event with host "Jane Doe" and Jane going with her own row
- **WHEN** a directory admin rejects the event
- **THEN** Jane's row stays

### Requirement: Host links apply from release on

Host links SHALL be written only by creates and edits through the LabOS write path after this change, and by the host links backfill route. Events approved before it SHALL keep their links and guest rows until one is edited or the backfill runs on it. The events sync from the PL events app SHALL NOT write host links.

#### Scenario: An event approved before the release

- **GIVEN** an event approved before this change with host "Jane Doe" (one member)
- **WHEN** nobody edits it and the backfill does not run on it
- **THEN** Jane is not marked as going by this change

#### Scenario: An event from the events app

- **WHEN** the events sync writes an event with host "Jane Doe"
- **THEN** it gets no host link from that name

### Requirement: Not going to a named event stays

When a member's row for an event is removed through the attendance routes (not going to that event, leaving the whole gathering, or dropping the event from the plans form), by the member or a directory admin, the system SHALL store that the member is not going. Later edits, approvals and re-approvals SHALL NOT mark that member as going to that event again.

#### Scenario: A member host says not going

- **GIVEN** an approved event with Jane going as linked host
- **WHEN** Jane posts `{ membersAndEvents: [{ memberUid: <Jane>, events: [<event>] }] }`
- **THEN** Jane leaves the going list
- **AND** after the submitter edits the event and an admin approves it again, Jane is still not going

#### Scenario: A named speaker says not going

- **GIVEN** an approved event with member X linked as `SPEAKER` and going
- **WHEN** X marks not going and the event is edited
- **THEN** X is still not going

#### Scenario: An admin removes a named member

- **GIVEN** an approved event with Jane going as linked host
- **WHEN** a directory admin removes Jane's row for that event
- **THEN** a later edit does not mark Jane as going

### Requirement: Not going waits for an event edit

The routes that store "not going" (not going to an event, leaving the gathering, the plans form) SHALL lock the rows of those events (`SELECT ... FOR UPDATE`; leaving the gathering locks every event at it) before they read or remove guest rows. An event edit locks its event row when it updates it, so the two run one after the other: an edit at the same time cannot add the member back, and it does not fail.

#### Scenario: Not going while the submitter edits

- **GIVEN** an approved event with Jane going as linked host
- **WHEN** Jane marks not going while the submitter saves an edit of the event
- **THEN** Jane is not going after both finish, and the edit succeeds

### Requirement: Going again clears not going

When a member is added as going to an event (`POST /v1/irl/locations/:uid/guests` with that event, or the plans form selecting it), the stored "not going" for that member and event SHALL be removed. A later sync of named members SHALL then keep the member's row and set their role flags.

#### Scenario: A host changes their mind

- **GIVEN** Jane, a linked host, marked not going
- **WHEN** Jane marks going again and the event is then edited and approved again
- **THEN** Jane is in the going list with the host flag

### Requirement: A member host matched by email is linked and going

A host or co-host with a stored email match to a visible member (LAB-3755) SHALL be linked as `HOST` or `CO_HOST`, and marked going while the event is approved, as one matched by name. When the match is dropped or changes, the link and the guest row that came from it SHALL go. An email that gives no match SHALL mark nobody as going.

#### Scenario: Matched by email

- **WHEN** a directory admin saves an event with host "Janie Doe" and the email of the member "Jane Doe"
- **THEN** Jane is linked as `HOST` and going

#### Scenario: The host name changes and no email is sent

- **GIVEN** that event
- **WHEN** the host name is changed to "Jane Other" with no email
- **THEN** Jane's `HOST` link and guest row are gone

#### Scenario: A contact person's email

- **WHEN** an event is saved with host "Protocol Labs" and Jane's email
- **THEN** Jane is not linked and not going
