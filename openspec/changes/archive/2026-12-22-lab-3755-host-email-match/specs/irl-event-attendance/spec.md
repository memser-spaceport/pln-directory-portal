## ADDED Requirements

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

## MODIFIED Requirements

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
