## ADDED Requirements

### Requirement: Soon changes get an individual notice

A change SHALL get an individual in-app notice when the email rule says it is soon (LAB-3794): a new event that starts before the member's next Monday 08:00 send, or a change or removal whose old or new start is before that send. The member's zone SHALL be the calendar email zone. Email frequency SHALL NOT change this. Who is told, and which edits count, SHALL stay as they are.

#### Scenario: New event before next Monday

- **WHEN** a new matching event starts before the member's next Monday 08:00 send
- **THEN** the member gets an individual in-app notice

#### Scenario: Move across the cutoff

- **GIVEN** an event that starts before the next Monday send
- **WHEN** it moves to a date after that send
- **THEN** the member gets an individual notice about the new date

### Requirement: Later changes wait for the Monday summary

A change that is not soon SHALL NOT get an individual notice. It SHALL wait for one in-app summary, "New events this week" / "Open your calendars to see them.", linking `/events/calendars`, from Monday 08:00 to the end of that Monday in the member's zone. One held change SHALL still give that summary. A week with nothing left to tell SHALL give none. The summary SHALL name no calendar. A scan gap over 30 minutes SHALL still tell nobody about new finds; held items already stored SHALL still go on Monday.

#### Scenario: Later new event

- **WHEN** a new matching event starts at or after the next Monday send
- **THEN** the member gets no individual notice, and the next Monday summary

#### Scenario: Unsubscribed member

- **GIVEN** a member who does not subscribe to a matching calendar
- **WHEN** a soon event and a later event change
- **THEN** the member gets neither notice

## MODIFIED Requirements

### Requirement: Five notices a day, then one summary

A member SHALL get at most 5 individual soon notices per UTC day, the soonest events of a scan first. The first change over that SHALL give one more, "More changes in your calendars today", which links to `/events/calendars`, has no number, and is sent once a day. A notice that was skipped, or dropped after 30 minutes, SHALL NOT count, and a summary that was SHALL NOT use up the day's one. Later changes held for Monday SHALL NOT count.

#### Scenario: Many events at once

- **WHEN** 30 soon events are added in a member's calendars
- **THEN** the member gets notices for the 5 soonest and one summary
