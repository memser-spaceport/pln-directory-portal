## ADDED Requirements

### Requirement: The headings of the calendar emails

A right-away email (S1, S2, removed) SHALL have its heading only, with no line on why it did not wait for Monday. The weekly email's heading SHALL be "New events this week"; its subject ("This week in your calendars: …") and count subline stay. S1 and S2 SHALL name in their reason the one calendar their heading and "Unsubscribe from" name. The combined email keeps its words.

#### Scenario: The weekly heading

- **WHEN** a Monday email goes
- **THEN** its subject starts "This week in your calendars:" and its heading reads "New events this week"

### Requirement: The reason names the calendars of this email

In the weekly email, the sentence that says why the member gets it SHALL name only the calendars that brought something into that email: up to 3 in full ("the Neurotech, Lisbon and Berlin calendars"), from 4 on the first 2 and "and N other calendars". It SHALL say "You created" when all of them are the member's own, "You're subscribed to" when none is, and "You subscribed to or created" for both. A calendar the reader may not open SHALL be neither named nor counted.

#### Scenario: Four calendars

- **GIVEN** a weekly email whose events came through Neurotech, Lisbon, Berlin and AI
- **WHEN** it goes
- **THEN** it reads "You're subscribed to the Neurotech, Lisbon and 2 other calendars"

#### Scenario: A followed calendar with nothing this week

- **GIVEN** a member who follows Lisbon, Berlin and Neurotech
- **WHEN** only Lisbon has a new event this week
- **THEN** the email reads "You're subscribed to the Lisbon calendar"

### Requirement: A new place reads differently from the old one

A place SHALL be written as the venue, then the city unless the venue already names it as one of its comma parts ("1 Market St, San Francisco", never "1 Market St, San Francisco, San Francisco"). In the weekly and combined lists a new place SHALL show the city, and the whole place when the city stayed the same, so the new and old values always differ (never "San Francisco (was San Francisco)").

#### Scenario: A new street in the same city

- **GIVEN** an event that moves from 500 Howard St to 1 Market St, both in San Francisco
- **WHEN** the Monday email lists it
- **THEN** it reads "1 Market St, San Francisco (was 500 Howard St, San Francisco)"

#### Scenario: An address that names the city

- **GIVEN** an event whose address is "1 Market St, San Francisco" in San Francisco
- **WHEN** a new-place email tells it
- **THEN** the card and the preview text name San Francisco once per place

## MODIFIED Requirements

### Requirement: A frequency per calendar

Each calendar of a member SHALL have a frequency: `WEEKLY` (no row), `INSTANT` ("As it happens": every new event and change right away) or `OFF`. An event in several of the member's calendars SHALL be one email, with the highest frequency of them; the weekly email shows it only through weekly calendars.

#### Scenario: Two calendars

- **GIVEN** an event in a weekly city and an "As it happens" focus area
- **WHEN** it is added
- **THEN** one email goes right away, and the Monday email names only the city

### Requirement: What a calendar email tells

An email SHALL compare what the member last knew with the event now: added then removed, or changed back, is nothing; an event that is over is dropped; an event in review waits. A removed event SHALL read "was removed from Events", never "cancelled". Dates and times SHALL be in the event's own zone.

#### Scenario: Changed back

- **WHEN** an event's date changes and changes back before the email
- **THEN** no email tells it

#### Scenario: Over by Monday

- **GIVEN** an event told right away on Wednesday that ends on Friday
- **WHEN** the Monday email goes
- **THEN** it does not list that event

### Requirement: At most 10 events in a list email

The weekly and combined emails SHALL list at most 10 events in all: removed events first, then new ones, then other updates, then "And N more" linking `/events/calendars`, removals over 10 included in N; the subject and preview count all of them. A removed event SHALL come before every other row, since the linked page does not show it; past 10 removals the email stays small enough that Gmail does not clip it and hide the unsubscribe link.

#### Scenario: 14 new events

- **WHEN** a member's week has 14 new events
- **THEN** the email lists 10 and says "And 4 more"

#### Scenario: 10 new events and a removal

- **WHEN** a combined email has 10 new events and 1 removed event
- **THEN** it lists the removal and 9 new events, and says "And 1 more"

#### Scenario: 60 removals

- **WHEN** a weekly email has 60 removed events, 3 new events and 2 other updates
- **THEN** it lists 10 removals and says "And 55 more", and its HTML is under 100 KB
