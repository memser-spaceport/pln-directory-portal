## ADDED Requirements

### Requirement: A claim takes all of its email's items

The claim of an email SHALL take every item the plan put in it, or nothing: when another run closed or held one of them since the plan, the claim is undone and a later run plans again. A right-away email SHALL never take an item held for the combined email.

#### Scenario: A run still sending while another holds its items

- **GIVEN** a right-away run is still sending, with two more of a member's emails planned
- **WHEN** another run uses the member's last right-away places for sooner events and holds those two
- **THEN** the first run does not send them, and the combined email tells each of them once

#### Scenario: An item closed between the plan and the claim

- **WHEN** another run closes one item of a planned combined email before it is claimed
- **THEN** that email is not sent, its items stay open, and the next hourly run sends the rest

## MODIFIED Requirements

### Requirement: Monday tells what no right-away email told

The weekly email SHALL also hold the events of "As it happens" calendars that no right-away email told or holds (a calendar switched after the event waited, or an item too old to go right away). When a right-away email told an earlier change of the event, Monday SHALL tell only what changed after it, compared with what that email told; with nothing after it, nothing. An item held for the combined email SHALL go only there.

#### Scenario: Switched to As it happens

- **GIVEN** an April event waits for Monday
- **WHEN** the member switches that calendar to "As it happens"
- **THEN** Monday's email still tells it

#### Scenario: Told right away, then a change waited

- **GIVEN** an "As it happens" calendar's event on April 10 was told right away
- **WHEN** the member sets the calendar to weekly, the event moves to April 12, and the member sets it back before Monday
- **THEN** Monday's email tells the new date, April 12, was April 10, as an update

### Requirement: At most 10 events in a list email

The weekly and combined emails SHALL list at most 10 events: removed events first, all of them, then new ones, then other updates, then "And N more" linking `/events/calendars`; the subject and preview count all of them. A removed event SHALL never be behind "And N more": it is not on the linked page.

#### Scenario: 14 new events

- **WHEN** a member's week has 14 new events
- **THEN** the email lists 10 and says "And 4 more"

#### Scenario: 10 new events and a removal

- **WHEN** a combined email has 10 new events and 1 removed event
- **THEN** it lists the removal and 9 new events, and says "And 1 more"
