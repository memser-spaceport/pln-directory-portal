## MODIFIED Requirements

### Requirement: Three right-away emails a day, then one combined email

A member SHALL get at most 3 right-away emails in their local day. Later ones SHALL be held, and the next hourly run SHALL send all held items as one combined email (`combined:<UTC hour>`). A held item SHALL not expire by age; one with nothing left to tell is closed and logged; none is dropped silently. The combined email SHALL name only calendars not set to off; with all of them off, there is none.

#### Scenario: Five at once

- **WHEN** five events due right away are found at once
- **THEN** three go right away and the next hourly run sends one email with the other two

#### Scenario: Set to off after the hold

- **GIVEN** two items are held for a member through a city and a focus area
- **WHEN** the member sets the focus area to off before the hourly run
- **THEN** the combined email names only the city

### Requirement: Each calendar email goes at most once

Each email SHALL be claimed (member and send key, unique) right before it is sent, one at a time. An error on one email SHALL not stop the others; before SES was called it frees that email. A row left `CLAIMED`, by a crash or an SES error that may mean it was sent, SHALL count as sent: its items are never sent again. Only an error SES surely did not take SHALL be tried again, 3 times in a run; after that the row is `FAILED`, its items open again and its key is freed for up to 3 runs.

#### Scenario: Two runs at once

- **WHEN** two pods run the job at the same time
- **THEN** one email goes

#### Scenario: A database error on one email

- **GIVEN** four members are due an email
- **WHEN** a database call fails for the first one
- **THEN** the other three are sent in the same run

## ADDED Requirements

### Requirement: An event the member never heard of is new

An item SHALL compare with what the member last knew. When no email told the member of an event that was new to them, a later change SHALL be told as a new event (S1) with what it is now, and its removal SHALL be nothing.

#### Scenario: New, then moved before any email

- **GIVEN** an event in April waits for the weekly email
- **WHEN** it moves to this Friday
- **THEN** the right-away email says it is new, on Friday

### Requirement: The words of a change

A time change SHALL show the start, or the whole time range when only the end moved. When nothing stayed the same (date, time and place in one edit), the email SHALL have no "is the same" sentence.

#### Scenario: Only the end moved

- **WHEN** an event's end moves from 9:00 PM to 10:00 PM
- **THEN** the subject says it is now 6:00 – 10:00 PM, and the email says it was 6:00 – 9:00 PM

### Requirement: Monday takes what came before 08:00

The weekly email of a Monday SHALL take only items written before that Monday 08:00 in the member's zone; later ones wait for the next Monday.

#### Scenario: After a quiet week

- **GIVEN** nothing came in a week
- **WHEN** an event is added on Monday at 11:00 the member's time
- **THEN** no weekly email goes that day; it is in the next Monday's

### Requirement: Monday tells what no right-away email told

The weekly email SHALL also hold the events of "As it happens" calendars that no right-away email told or holds (a calendar switched after the event waited, or an item too old to go right away).

#### Scenario: Switched to As it happens

- **GIVEN** an April event waits for Monday
- **WHEN** the member switches that calendar to "As it happens"
- **THEN** Monday's email still tells it

### Requirement: At most 10 events in a list email

The weekly and combined emails SHALL list at most 10 events, new ones first, then "And N more" linking `/events/calendars`; the subject and preview count all of them.

#### Scenario: 14 new events

- **WHEN** a member's week has 14 new events
- **THEN** the email lists 10 and says "And 4 more"

### Requirement: A long gap gives no backlog

A real run more than 3 days after the last real run (`lastRunAt`; a dry run does not count) SHALL close the open items of both lanes, but those written in the last 10 minutes.

#### Scenario: Off for five weeks

- **GIVEN** items were open when the emails were switched off for five weeks
- **WHEN** they are switched on again
- **THEN** none of those items is sent; a new event found a minute before is

### Requirement: A dry run shows what old subscriptions would bring

Before the first real run, a dry run of the scan SHALL log how many members would get items, and for how many changes, if every subscription counted. Counts only.

#### Scenario: Deciding the switch-on rule

- **GIVEN** a member followed a city before the first real run
- **WHEN** a dry run finds an event there
- **THEN** no item is written, and the log says 1 member would get items for 1 change

### Requirement: The member's zone

The zone that decides when a member's emails go SHALL come from their profile location: the zone point nearest to them gives the clock (offsets in January and July), and the zone of their country with that clock is used, the more populous one first. No country: America/New_York.

#### Scenario: Austin

- **WHEN** a member in Austin, Texas gets a weekly email, in January or July
- **THEN** it goes Monday 08:00 Central time

### Requirement: Each distinct change is matched once

The send-time check of who still hears of a change SHALL match each distinct change once and look members up in the result, whatever the number of members.

#### Scenario: 2,000 members, 20 events

- **WHEN** 2,000 members follow a city that gets 20 events
- **THEN** the weekly run matches 20 changes, not 40,000

### Requirement: A stop link of a calendar made private

A stop or resume link of a calendar made private that the member still follows SHALL work as for any calendar, without its name (`calendarName` null). A calendar the member no longer follows SHALL change nothing.

#### Scenario: Made private

- **GIVEN** a member follows a calendar that is then made private
- **WHEN** they click its stop link in an older email
- **THEN** the calendar is set to off, unnamed, and resume puts its frequency back
