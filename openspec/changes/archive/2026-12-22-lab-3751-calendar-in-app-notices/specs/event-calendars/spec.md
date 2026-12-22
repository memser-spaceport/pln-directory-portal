## REMOVED Requirements

### Requirement: Members follow focus areas, cities and shared calendars

**Reason**: An owner can now follow and unfollow their own calendar; it was a 404.

**Migration**: Replaced by "Members follow focus areas, cities, shared calendars and their own". Owners are subscribed by default, so nothing has to be sent for existing calendars.

## ADDED Requirements

### Requirement: Members follow focus areas, cities, shared calendars and their own

`POST /v1/irl/calendar-follows` with `{ type, value }` SHALL need a signed-in member and answer 201 `{ following: true, type, value }`. `FOCUS_AREA` SHALL accept `FA1`..`FA4` in any case and store the code. `CITY` SHALL accept 1 to 120 characters after trimming. `EVENT_CALENDAR` SHALL accept another member's `MEMBERS` or `LINK` calendar, and the member's own. Following twice, also in parallel, SHALL keep one row (`ON CONFLICT DO NOTHING`) and answer 201 each time.

#### Scenario: Private or unknown calendar

- **WHEN** a member follows another member's private calendar or an unknown uid
- **THEN** the answer is the same 404 and nothing is written

### Requirement: Changed events are found by comparing, not at the writes

While `inApp` is on, a scan SHALL run every minute and compare visible events that have not ended with a stored snapshot, whoever wrote them. One API instance SHALL scan at a time (Postgres advisory lock); the snapshot, the changes and the claims SHALL be stored in one transaction. A scan with nothing changed SHALL read no event in full. While `inApp` is off no scan SHALL run.

#### Scenario: Two instances

- **WHEN** two instances scan at the same moment and one event is new
- **THEN** each recipient gets one notice

#### Scenario: Switched off

- **GIVEN** `EVENT_CALENDAR_IN_APP_ENABLED` is not `true`
- **WHEN** a minute passes
- **THEN** no table is read

### Requirement: What counts as a change

An event SHALL be NEW when it first becomes visible, UPDATED when its shown date, time or place (online, city or venue address) changes, and REMOVED when it is deleted, or rejected after it was approved, before it ended. A gathering given another city SHALL count as a new place of its events. An edit of tags, hosts, name or text, a new spelling of a city or address, and an event's end SHALL tell nobody. An approved event sent back to pending SHALL NOT be new again.

#### Scenario: Renamed gathering

- **GIVEN** an event in the gathering Lisbon
- **WHEN** the gathering is renamed to Porto
- **THEN** the event has a new place, though its own row did not change

#### Scenario: Natural end

- **WHEN** an event ends, and is deleted a day later
- **THEN** nobody is told

#### Scenario: Tag edit

- **WHEN** an event gets another focus area tag
- **THEN** nobody is told, and its next change is matched with the new tag

### Requirement: A removed event

An event that is deleted, or rejected after it was approved, before it ended SHALL be told as removed from Events, with its last known date and city. No notice SHALL say that an event is cancelled: events have no cancelled state.

#### Scenario: Deleted event

- **WHEN** the event "Demo Day" on Apr 10 in Lisbon is deleted
- **THEN** the notice says "Demo Day was removed from Events" and "It was listed for Apr 10 in Lisbon."
- **AND** it opens the calendars page

### Requirement: A removed copy is not told

A removal SHALL tell nobody while a visible event that has not ended has the same name (letter case and outer spaces aside) and the same start date. The start date SHALL be the calendar day of the start, each event's read in its own time zone (else its gathering's, else UTC). Time of day, end and city SHALL NOT count. This SHALL be checked when the removal is found, and again for a notice sent late.

#### Scenario: Duplicate cleaned up

- **GIVEN** two visible events "Demo Day" and "demo day " that both start on Apr 10
- **WHEN** one of them is deleted
- **THEN** nobody is told

#### Scenario: Another day in its own zone

- **GIVEN** "Demo Day" starts on Apr 10 in Lisbon, and another "Demo Day" at 01:00 on Apr 11 in Tokyo, still Apr 10 in UTC
- **WHEN** the one in Lisbon is deleted
- **THEN** the removal is told

#### Scenario: The copy is not visible

- **GIVEN** the other "Demo Day" is pending, rejected, deleted or over
- **WHEN** this one is deleted
- **THEN** the removal is told

### Requirement: A submission and its quick fixes are one notice

A change SHALL be told once the event's last edit is 2 minutes old, with the values it has then.

#### Scenario: Quick fix

- **WHEN** an event is approved and its date is corrected a minute later
- **THEN** there is one notice, for a new event, with the corrected date

### Requirement: No backlog

The first scan, and a scan more than 30 minutes after the last one (switched off, an outage), SHALL only store what it finds and tell nobody, then or later. After a shorter gap the changes made in it SHALL be told.

#### Scenario: Switched on

- **GIVEN** 10 upcoming events
- **WHEN** the in-app switch is turned on for the first time
- **THEN** nobody is told about them, and the next new event is told

### Requirement: Who is told about a change

A change SHALL be told to the members who follow a matching focus area, city, or `MEMBERS` or `LINK` calendar, and to the owners of matching calendars who are subscribed to their own. A calendar matches on the event as it was or as it is. It SHALL NOT be told to the event's submitter, its hosts and co-hosts, a member the directory does not show, a deleted or Rejected member, or anyone who subscribed after the change was made.

#### Scenario: Moved event

- **WHEN** an event moves from Lisbon to Berlin
- **THEN** the followers of both cities are told, each once

#### Scenario: Calendar made private

- **GIVEN** a member follows a calendar that its owner has made `PRIVATE`
- **WHEN** a matching event is added
- **THEN** the owner is told and the follower is not

#### Scenario: Subscribed between the change and the scan

- **GIVEN** an event is published at 10:01 and the next scan that can tell it is at 10:04
- **WHEN** a member follows its city, or makes a matching calendar, at 10:02
- **THEN** they are not told about it

### Requirement: The time of a change

A change SHALL count from the event's last edit; from the gathering's last edit when the gathering was renamed or got another time zone and that is what differs; and from the scan when the event is gone from the database.

#### Scenario: Renamed gathering, then a tag edit

- **GIVEN** a gathering is renamed at 10:01 and one of its events gets a tag at 10:04
- **WHEN** a member follows the event's focus area at 10:02
- **THEN** they are not told about the new place

### Requirement: A notice sent late is checked again

A notice that an instance stored and did not send SHALL be sent by a later scan within 30 minutes. Before that the member SHALL be checked again, and the event: a member who would not be told any more, an event that is deleted or rejected, and a removed event that is back SHALL be skipped for good. While the event is in review or a draft again the notice SHALL wait, within the same 30 minutes.

#### Scenario: Back in review for a while

- **GIVEN** an instance stopped before it sent a notice about a new event
- **WHEN** the event is sent back to pending and approved again 15 minutes later
- **THEN** the notice is sent then

#### Scenario: Unfollowed meanwhile

- **GIVEN** an instance stopped before it sent a notice
- **WHEN** the member unfollows the calendar before the next scan
- **THEN** the notice is not sent

### Requirement: One notice per change and member

A member SHALL get at most one notice for one change, however many of their calendars match, and another for a later change of the same event. A notice SHALL be claimed under a unique key before it is sent; a failed one is not sent again.

#### Scenario: Three matching calendars

- **WHEN** a new event matches three calendars of one member
- **THEN** the member gets one notice

#### Scenario: New, then moved

- **GIVEN** a member was told about a new event
- **WHEN** its date changes later
- **THEN** the member is told about the new date

### Requirement: Five notices a day, then one summary

A member SHALL get at most 5 notices about changes per UTC day, the soonest events of a scan first. The first change over that SHALL give one more, "More changes in your calendars today", which links to `/events/calendars`, has no number, and is sent once a day. A notice that was skipped, or dropped after 30 minutes, SHALL NOT count, and a summary that was SHALL NOT use up the day's one.

#### Scenario: Many events at once

- **WHEN** 30 events are added in a member's calendars
- **THEN** the member gets notices for the 5 soonest and one summary

### Requirement: A notice names no calendar

No text, link or metadata of a notice SHALL carry a calendar's name, uid or owner. A private calendar's name is its owner's only, and the notice about an event is the same whichever calendar matched.

#### Scenario: Private calendar

- **WHEN** an owner and a follower of a city are told about one event that also matches the owner's private calendar
- **THEN** both get the same notice, without the calendar's name

### Requirement: An owner is subscribed to their own calendar

The owner SHALL be subscribed to each calendar they own, existing ones included, until they turn it off with `DELETE /v1/irl/calendar-follows?type=EVENT_CALENDAR&value=<uid>`; `POST /v1/irl/calendar-follows` SHALL turn it on again, for a calendar of any visibility. `isFollowed` SHALL tell the owner, and only the owner, their choice. No follow row SHALL be written, `updatedAt` SHALL NOT change, and the calendar SHALL NOT be listed in `followed.calendars`.

#### Scenario: Off and on

- **WHEN** an owner unfollows their private calendar, and later follows it
- **THEN** its `isFollowed` is false and then true, and other members see no difference
