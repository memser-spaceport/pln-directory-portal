## ADDED Requirements

### Requirement: Member hosts are linked to the event when it is saved

Each create and edit of an event through the LabOS write path (submit form, MCP, partner key) SHALL link each host and co-host whose name matches exactly one member under the event read's host match rule: `HOST` for the host, `CO_HOST` for a co-host. A name that matches a team, nobody, or two or more members or teams SHALL link nobody. An edit SHALL drop the links of names that are gone.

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

### Requirement: A member host is going when the event is approved

A linked member host or co-host SHALL be marked as going, with the host flag, while the event is approved, not deleted and has a gathering, as other named members are. The submitter SHALL NOT be marked unless they are a host. A team host SHALL mark no member of the team and no team lead. A virtual event, which has no gathering, SHALL mark nobody.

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

### Requirement: Host links apply from release on

Host links SHALL be written only by creates and edits through the LabOS write path after this change. Events approved before it SHALL keep their links and guest rows until one is edited. Events synced from the PL events app SHALL NOT get host links.

#### Scenario: An event approved before the release

- **GIVEN** an event approved before this change with host "Jane Doe" (one member)
- **WHEN** nobody edits it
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

### Requirement: Going again clears not going

When a member is added as going to an event (`POST /v1/irl/locations/:uid/guests` with that event, or the plans form selecting it), the stored "not going" for that member and event SHALL be removed. A later sync of named members SHALL then keep the member's row and set their role flags.

#### Scenario: A host changes their mind

- **GIVEN** Jane, a linked host, marked not going
- **WHEN** Jane marks going again and the event is then edited and approved again
- **THEN** Jane is in the going list with the host flag
