# event-calendars Specification

## Purpose

Custom event calendars (LAB-3664, Goal LAB-3663): a member saves a named set of All Events filters, shares it privately, with members or by link, and follows focus areas, cities and other members' shared calendars. The backend stores and guards calendars and follows; the frontend counts and lists the matching events with the All Events filter. For notifications the backend decides which events a calendar holds, by the same rules (LAB-3751). It finds changed events every minute and tells followers and owners in the app: soon changes at once, later ones in one Monday summary (LAB-3794). The backend also lists every city and host name on visible events, so a calendar can filter by one with no upcoming event (LAB-3712).

## Requirements

### Requirement: A member creates custom calendars

`POST /v1/irl/calendars` SHALL need a signed-in member (401 otherwise) and answer 201 with the calendar. A calendar SHALL have a `uid` of 16 random bytes in base64url (22 URL-safe characters; never a name slug or a `cuid`, as it is a LINK calendar's only secret), a name (trimmed, 1 to 80 characters), an optional description (at most 500; empty is none), filters `focus`, `city`, `host`, `topic`, and a visibility `PRIVATE` (default), `MEMBERS` or `LINK`.

#### Scenario: Defaults

- **WHEN** a member creates a calendar with a name and one city
- **THEN** it is `PRIVATE`, `isOwner` is true, and the other filter lists are empty

#### Scenario: Random uid

- **WHEN** a member creates two calendars
- **THEN** their uids differ and each matches `^[A-Za-z0-9_-]{22}$`

### Requirement: Filters are stored and guarded

Each filter list SHALL be trimmed, without empty values and without repeats ignoring case (first spelling kept), at most 20 values of at most 120 characters. `focus` SHALL hold only `FA1`..`FA4`, upper-cased. A calendar SHALL have at least one value across the four lists. No route SHALL return a calendar's events or their number: the frontend runs the All Events filter over these lists.

#### Scenario: Normalised filters

- **WHEN** focus `['fa4', 'FA4']` and cities `[' Lisbon ', 'lisbon']` are sent
- **THEN** the calendar stores focus `['FA4']` and cities `['Lisbon']`

#### Scenario: Refused filters

- **WHEN** a focus area name, `FA5`, 21 distinct cities or no value at all is sent
- **THEN** the answer is 400 and nothing is written

### Requirement: Filters are evaluated for notifications by the page's rules

For notifications the backend SHALL decide whether an event is in a calendar exactly as the calendar page does. An event SHALL match a filter list when it has any one of its values, and a calendar when it matches every list that is not empty. Values SHALL be compared whole, ignoring case. The query of `GET /v1/irl/events` SHALL NOT be used for this: it matches hosts and tags differently.

#### Scenario: Several lists

- **GIVEN** a calendar with focus `FA1` and `FA4` and the city Lisbon
- **WHEN** an event tagged `FA4` is in Lisbon, and another tagged `FA4` is in Berlin
- **THEN** the first is in the calendar and the second is not

#### Scenario: Whole values

- **WHEN** a calendar has the topic `AI` and an event has the tag `AI agents`
- **THEN** the event is not in the calendar

### Requirement: The values an event has for each filter list

An event's values, trimmed, SHALL be: `focus`, its tags that are `FA1`..`FA4` in any case; `topic`, its other tags; `city`, its gathering's name up to the first comma, and none for "Others", "Online" or no gathering; `host`, the names of its host and co-hosts.

#### Scenario: Co-host

- **WHEN** a calendar has the host `BlueYard` and an event has the co-host `BlueYard`
- **THEN** the event is in the calendar

#### Scenario: City names

- **WHEN** a calendar has the city `New York` and an event is in the gathering `new york`
- **THEN** the event is in the calendar

#### Scenario: Online is not a city

- **WHEN** a calendar has the city `Online` and an event is in the gathering `Online`
- **THEN** the event is not in the calendar

#### Scenario: Focus area tag

- **WHEN** an event has the tag `fa4`
- **THEN** it is in a calendar with the focus area `FA4` and not in one with the topic `fa4`

### Requirement: A followed focus area or city is a calendar of that value

For notifications a `FOCUS_AREA` follow SHALL count as a calendar with that one focus area, and a `CITY` follow as one with that one city. A follow of any other kind SHALL have no filters of its own, and SHALL never be read as empty filters, which match every event.

#### Scenario: City follow

- **GIVEN** a member follows the city Lisbon
- **WHEN** an event is in `Lisbon, Portugal`
- **THEN** the event matches the follow

### Requirement: One case table for both repositories

`libs/contracts/src/pl-event-calendar-match.cases.json` SHALL hold events, filters and the expected result. The frontend repository SHALL keep the same file, and each repository SHALL run its own matcher on every case. A change of a rule SHALL change both copies.

#### Scenario: A rule changes on one side

- **WHEN** one matcher stops counting co-hosts
- **THEN** a case fails in that repository

### Requirement: The pages can read which notifications are on

`GET /v1/irl/calendar-notifications` SHALL answer 200 `{ inApp, email }` to anyone, signed in or not. `inApp` SHALL be true only when `EVENT_CALENDAR_IN_APP_ENABLED` is `true`, and `email` only when `EVENT_CALENDAR_EMAIL_ENABLED` is `true`, `EVENT_CALENDAR_EMAIL_DRY_RUN` is `false` and `inApp` is true; letter case and spaces around the value are ignored. Both are off by default. The answer SHALL carry `Cache-Control: no-store` and skip the response cache.

#### Scenario: Default

- **GIVEN** neither variable is set
- **WHEN** a signed-out visitor reads the route
- **THEN** the answer is `{ inApp: false, email: false }`

#### Scenario: Email without in-app

- **GIVEN** `EVENT_CALENDAR_EMAIL_ENABLED` is `True` and `EVENT_CALENDAR_IN_APP_ENABLED` is not set
- **WHEN** the route is read
- **THEN** `email` is false

#### Scenario: Email in a dry run

- **GIVEN** in-app and email are on and `EVENT_CALENDAR_EMAIL_DRY_RUN` is not set
- **WHEN** the route is read
- **THEN** `email` is false, so no page promises an email that is not sent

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

A notice that an instance stored and did not send SHALL be sent by a later scan within 30 minutes. A scan SHALL leave the notices of another scan alone until they are 30 seconds old, as that scan may still wait for the web app. Before such a notice is sent the member SHALL be checked again, and the event: a member who would not be told any more, an event that is deleted or rejected, and a removed event that is back SHALL be skipped for good. While the event is in review or a draft again the notice SHALL wait, within the same 30 minutes.

#### Scenario: Back in review for a while

- **GIVEN** an instance stopped before it sent a notice about a new event
- **WHEN** the event is sent back to pending and approved again 15 minutes later
- **THEN** the notice is sent then

#### Scenario: Unfollowed meanwhile

- **GIVEN** an instance stopped before it sent a notice
- **WHEN** the member unfollows the calendar before the next scan
- **THEN** the notice is not sent

### Requirement: The web app drops its events list before the notices

A scan that found at least one change SHALL ask the web app once to drop its cached events list (tag `all-events`), after the changes are stored and before the first notice of that scan is sent. One second after that call, whatever its answer, and before the first notice, it SHALL open the web app's `/events/all` and `/api/events/past` once each, at the same time and without the token, so that it starts to read the lists of coming and past events again; when the first call was not made, as the web app's address or the token is not set, it SHALL NOT. The web app may answer with its old list and end that reading just after the first notice; the notices SHALL NOT wait for it. A scan that found no change, and a silent fill, SHALL make none of these calls. The notices SHALL wait at most 2 seconds for each call, 5 seconds in all, and SHALL be sent also when a call fails or gets no answer; each such call SHALL be logged once, without the token: as an error, except that a page over its 2 seconds is information, as that is expected while the web app's cache is cold. The API's own cache SHALL stay as it is.

#### Scenario: Two events moved in one scan

- **WHEN** a scan finds a new date for two events
- **THEN** the web app is asked once, `/events/all` and `/api/events/past` are opened once each, and then the notices go out

#### Scenario: The web app does not answer

- **WHEN** a scan finds a change and the web app answers none of the calls
- **THEN** the notices go out after 5 seconds, and each call is logged once, the first as an error and the pages as information

#### Scenario: Only tags edited

- **WHEN** a scan finds only an event with other tags
- **THEN** the web app is not asked

#### Scenario: Two instances

- **GIVEN** an instance stored a notice and waits for the web app
- **WHEN** another instance scans 2 seconds later
- **THEN** it does not send that notice, and the first instance sends it after its calls to the web app

### Requirement: One notice per change and member

A member SHALL get at most one notice for one change, however many of their calendars match, and another for a later change of the same event. A notice SHALL be claimed under a unique key before it is sent; a failed one is not sent again.

#### Scenario: Three matching calendars

- **WHEN** a new event matches three calendars of one member
- **THEN** the member gets one notice

#### Scenario: New, then moved

- **GIVEN** a member was told about a new event
- **WHEN** its date changes later
- **THEN** the member is told about the new date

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

### Requirement: Five notices a day, then one summary

A member SHALL get at most 5 individual soon notices per UTC day, the soonest events of a scan first. The first change over that SHALL give one more, "More changes in your calendars today", which links to `/events/calendars`, has no number, and is sent once a day. A notice that was skipped, or dropped after 30 minutes, SHALL NOT count, and a summary that was SHALL NOT use up the day's one. Later changes held for Monday SHALL NOT count.

#### Scenario: Many events at once

- **WHEN** 30 soon events are added in a member's calendars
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

### Requirement: Every city and host of visible events can be offered

`GET /v1/irl/events/facets` SHALL need a user token (401 otherwise), take no query, skip the response cache and answer `{ cities, hosts }`, each a list of `{ name, count }` from every approved, not deleted event, whatever its date. It SHALL NOT depend on `EVENTS_LOCAL_SUBMIT_ENABLED` and SHALL be matched before `GET /v1/irl/events/:uid`. It is exempt from `page` + `limit`: the frontend offers the whole list.

#### Scenario: A city with only past events

- **GIVEN** the only events in Cannes have ended
- **WHEN** a signed-in caller reads the facets
- **THEN** `cities` has Cannes with the number of those events

#### Scenario: Events that are not visible

- **GIVEN** a deleted event and one that is not approved
- **WHEN** a signed-in caller reads the facets
- **THEN** neither adds a city, a host or a count

#### Scenario: Submit flag off

- **GIVEN** `EVENTS_LOCAL_SUBMIT_ENABLED` is off
- **WHEN** a signed-in caller, and then one without a token, reads the facets
- **THEN** the first gets 200 and the second 401

### Requirement: Facet names are the names the events list returns

A city SHALL be the event's `gathering.city` in `GET /v1/irl/events`; the gatherings "Online", "Others" and "Test gathering" (a test gathering on prod, any case) and an event with no gathering give none; the hosts of a "Test gathering" event still count. A host SHALL be the event's `host` or one of its `coHosts`, as that list names them; a stored comma list stays one name. A name over 120 characters SHALL be left out, as a calendar filter refuses it. The answer SHALL carry no uid, no host match and no private field.

#### Scenario: A co-host of a past event

- **GIVEN** a past event with the co-host BlueYard
- **WHEN** the facets are read
- **THEN** `hosts` has BlueYard

#### Scenario: No place

- **GIVEN** events in the gatherings `online`, `Others, United States` and `test GATHERING`
- **WHEN** the facets are read
- **THEN** `cities` has none of them (`Test gathering 2` would stay), and the events' hosts still count

### Requirement: Facets merge spellings by case only

Names that differ only by case SHALL be one entry, as the All Events filter ignores case; names that differ by an accent SHALL stay apart. The entry SHALL keep the spelling used by the most events and, on a tie, the one on the event with the latest start, whatever the row order. `count` SHALL be the number of events that match the name, so an event that repeats a name counts once. Each list SHALL be sorted by count, highest first, then by name A to Z ignoring case.

#### Scenario: Two spellings

- **GIVEN** two events in `Miami` and a later one in `miami`
- **WHEN** the facets are read
- **THEN** `cities` has one entry, `Miami`, with count 3

#### Scenario: Host and co-host of one event

- **GIVEN** an event with the host `EigenLayer` and the co-host `Eigenlayer`
- **WHEN** the facets are read
- **THEN** `hosts` has one entry for it, with count 1

#### Scenario: Accents

- **GIVEN** an event in `Zurich` and one in `Zürich`
- **WHEN** the facets are read
- **THEN** `cities` has both, with count 1 each

### Requirement: Bodies and queries are parsed in the controller

Each route SHALL parse its body or query with the contract's zod schema before any read or write, refuse unknown fields, and answer 400 with every problem in `message` as one line of text (`path: problem; ...`).

#### Scenario: Unknown field

- **WHEN** a create body carries `owner`
- **THEN** the answer is 400 naming `owner`

### Requirement: At most 50 calendars per member

Creating a 51st calendar SHALL answer 400. The count SHALL be taken inside the create transaction after a `FOR UPDATE` lock on the owner's member row, so two parallel creates cannot pass the cap. Other members' calendars SHALL NOT count.

#### Scenario: The cap

- **GIVEN** a member with 50 calendars
- **WHEN** they create another
- **THEN** the answer is 400 and they still have 50

### Requirement: Who can read a calendar

`GET /v1/irl/calendars/:uid` SHALL take an optional session. Its owner SHALL always read it. Anyone else SHALL get 404 for `PRIVATE`, 401 for `MEMBERS` when signed out, and 200 for `MEMBERS` when signed in and for `LINK`. An unknown uid SHALL get the same 404 as a private calendar. Error bodies SHALL NOT carry the calendar's name.

#### Scenario: Private calendar of another member

- **WHEN** a member or a signed-out visitor reads another member's private calendar
- **THEN** the answer is the same 404 as for an unknown uid

#### Scenario: Members calendar signed out

- **WHEN** a signed-out visitor reads a `MEMBERS` calendar
- **THEN** the answer is 401 without the calendar's name

### Requirement: The owner is shown only when the directory shows them

A calendar SHALL carry `owner` `{ uid, name, image }` when the owner is not deleted and passes `directoryVisibleMemberWhere` (approved, or holding `member.profile.visible` and not rejected), and `owner: null` otherwise, signed in or not, on every route.

#### Scenario: Unapproved owner

- **WHEN** anyone reads a `LINK` calendar whose owner is not approved and has no `member.profile.visible`
- **THEN** `owner` is null

### Requirement: Only the owner edits or deletes

`PATCH` and `DELETE /v1/irl/calendars/:uid` SHALL answer 404 to anyone but the owner and change nothing. `PATCH` SHALL change only the fields sent; `filters` replaces all four lists; `description: null` clears it; an empty body is 400. `DELETE` SHALL delete the calendar and every `EVENT_CALENDAR` follow of it in one transaction.

#### Scenario: Delete removes follows

- **GIVEN** two members follow a calendar
- **WHEN** its owner deletes it
- **THEN** both follows are gone and the members' other follows remain

### Requirement: Members follow focus areas, cities, shared calendars and their own

`POST /v1/irl/calendar-follows` with `{ type, value }` SHALL need a signed-in member and answer 201 `{ following: true, type, value }`. `FOCUS_AREA` SHALL accept `FA1`..`FA4` in any case and store the code. `CITY` SHALL accept 1 to 120 characters after trimming. `EVENT_CALENDAR` SHALL accept another member's `MEMBERS` or `LINK` calendar, and the member's own. Following twice, also in parallel, SHALL keep one row (`ON CONFLICT DO NOTHING`) and answer 201 each time.

#### Scenario: Private or unknown calendar

- **WHEN** a member follows another member's private calendar or an unknown uid
- **THEN** the answer is the same 404 and nothing is written

### Requirement: A city is one follow whatever its case

A member SHALL have at most one `CITY` follow per city ignoring case. The first spelling SHALL be stored and returned on later follows. Unfollowing in any case SHALL remove it. A member SHALL follow at most 100 cities: a new city above that is 400, checked in a transaction after a `FOR UPDATE` lock on the member's row; following a city already followed is not counted.

#### Scenario: Second spelling

- **GIVEN** a member follows `Lisbon`
- **WHEN** they follow `LISBON`
- **THEN** the answer's value is `Lisbon` and they have one city follow

#### Scenario: City cap

- **GIVEN** a member follows 100 cities
- **WHEN** they follow a new city, and then one they follow in another case
- **THEN** the first is 400 and writes nothing; the second answers 201 with the stored spelling

### Requirement: Unfollow is idempotent and confirms nothing

`DELETE /v1/irl/calendar-follows?type=&value=` SHALL need a signed-in member, remove only the caller's follow, and answer 200 `{ following: false, type, value }` even when nothing was followed or the uid is unknown. Its query SHALL be validated like the follow body. It SHALL also remove the caller's email frequency for that calendar, so a new subscription starts weekly; deleting a calendar removes every member's frequency for it.

#### Scenario: Unknown calendar

- **WHEN** a member unfollows an unknown calendar uid
- **THEN** the answer is 200 with `following: false`

#### Scenario: Subscribing again starts weekly

- **GIVEN** a member set a city, or their own calendar, to off
- **WHEN** they unsubscribe and subscribe again
- **THEN** its email frequency is weekly

### Requirement: The Your calendars lists

`GET /v1/irl/calendars/mine` SHALL need a signed-in member and return `created` (own calendars, newest first) and `followed`: `focusAreas` in FA order, `cities` in follow order (once each ignoring case), and `calendars`: other members' followed calendars that are `MEMBERS` or `LINK` now, in follow order, with `isFollowed` true. It is exempt from `page` + `limit`: a composite capped at 50 own calendars and the member's own follows, not a list.

#### Scenario: A followed calendar made private

- **GIVEN** a member follows a `MEMBERS` calendar
- **WHEN** its owner makes it `PRIVATE`, then `LINK` again
- **THEN** it leaves the member's `followed.calendars`, keeps the follow row, and comes back

### Requirement: Team follow reads ignore the new follow kinds

Every read of team follows SHALL filter `Follow` by `entityType = TEAM`: the followed team uids (teams list and search `isFollowed`, `followingOnly`, `followingTotal`, team news), follower counts, the followed teams list, a team's followers, the `TEAM_NEWS` push copy and the digest page.

#### Scenario: Same uid in another kind

- **GIVEN** a member with team follows and `FOCUS_AREA`, `CITY` and `EVENT_CALENDAR` rows whose `entityUid` equals a team uid
- **WHEN** any team read runs
- **THEN** it returns only the `TEAM` follows

### Requirement: Calendar routes are not cached

Every calendar and calendar-follow route SHALL answer per viewer and skip the response cache. `GET /calendars/mine` SHALL be matched before `GET /calendars/:uid`.

#### Scenario: Two viewers

- **WHEN** the owner and then a signed-out visitor read the same `PRIVATE` calendar
- **THEN** the owner gets 200 and the visitor 404

### Requirement: Calendar emails are off by default

The calendar emails SHALL run only while `EVENT_CALENDAR_IN_APP_ENABLED` and `EVENT_CALENDAR_EMAIL_ENABLED` are `true`. They SHALL be a dry run unless `EVENT_CALENDAR_EMAIL_DRY_RUN` is `false`: it logs counts and member uids and writes nothing a real run reads. `IS_EMAIL_ENABLED` SHALL decide whether SES is called, as for activation emails. Switched off, a run touches no table.

#### Scenario: Dry run, then a real run

- **GIVEN** a dry run listed an email
- **WHEN** a real run follows
- **THEN** it sends that email once, and the dry run claimed, closed and set nothing

### Requirement: An event soon goes right away

Every minute, a new event (S1), or a new date, time or place or a removal (S2), SHALL go right away when the event, for S2 its old or new start, starts before the member's next weekly send. One function (`nextWeeklySend`) SHALL give that border for both jobs: the first Monday 08:00 in the member's zone after now.

#### Scenario: Monday 07:00, added on Sunday

- **GIVEN** a member in New York and an event that starts Monday 07:00 there
- **WHEN** it is added on Sunday
- **THEN** it goes right away; one at Monday 09:00 waits for the weekly email

### Requirement: A frequency per calendar

Each calendar of a member SHALL have a frequency: `WEEKLY` (no row), `INSTANT` ("As it happens": every new event and change right away) or `OFF`. An event in several of the member's calendars SHALL be one email, with the highest frequency of them; the weekly email shows it only through weekly calendars.

#### Scenario: Two calendars

- **GIVEN** an event in a weekly city and an "As it happens" focus area
- **WHEN** it is added
- **THEN** one email goes right away, and the Monday email names only the city

### Requirement: Three right-away emails a day, then one combined email

A member SHALL get at most 3 right-away emails in their local day. Later ones SHALL be held, and the next hourly run SHALL send all held items as one combined email (`combined:<UTC hour>`). A held item SHALL not expire by age; one with nothing left to tell is closed and logged; none is dropped silently. The combined email SHALL name only calendars not set to off; with all of them off, there is none.

#### Scenario: Five at once

- **WHEN** five events due right away are found at once
- **THEN** three go right away and the next hourly run sends one email with the other two

#### Scenario: Set to off after the hold

- **GIVEN** two items are held for a member through a city and a focus area
- **WHEN** the member sets the focus area to off before the hourly run
- **THEN** the combined email names only the city

### Requirement: The weekly email

The weekly email (S3) SHALL go once per ISO week (`weekly:<week>`) to a member with something to tell, from Monday 08:00 to the end of that Monday in their zone, so a run missed at 08:00 loses nothing. It SHALL hold everything since the last one from weekly calendars, the right-away ones included; with nothing, there is no email.

#### Scenario: An outage at 08:00

- **WHEN** the first run that Monday is at 23:30 their time
- **THEN** the email goes; a run after their midnight waits for the next Monday

### Requirement: What a calendar email tells

An email SHALL compare what the member last knew with the event now: added then removed, or changed back, is nothing; an event that is over is dropped; an event in review waits. A removed event SHALL read "was removed from Events", never "cancelled". Dates and times SHALL be in the event's own zone.

#### Scenario: Changed back

- **WHEN** an event's date changes and changes back before the email
- **THEN** no email tells it

#### Scenario: Over by Monday

- **GIVEN** an event told right away on Wednesday that ends on Friday
- **WHEN** the Monday email goes
- **THEN** it does not list that event

### Requirement: Who gets a calendar email

Recipients SHALL be found by the in-app notices' rule, asked again at send time with the calendars and frequencies of then and as of the change: a subscription made after the change does not bring it. An owner gets emails only while their notices are on and their frequency is not off. Members without an email, with an inactive one, deleted, service accounts, or with calendar emails off get none.

#### Scenario: Owner set to off

- **GIVEN** an owner's own calendar is set to off
- **WHEN** an event in it is added
- **THEN** the owner gets no email

### Requirement: Old subscriptions and the switch-on

By default only subscriptions, and owners' calendars turned on, from the first real run on SHALL bring emails (`emailSendingStartedAt`), decided in one function, `calendarEmailSubscribedFrom`. The first real run SHALL close every item written before it, and a right-away item older than two days goes only in the weekly email, so nobody gets a backlog.

#### Scenario: Switch-on

- **GIVEN** the scan wrote items before the first real run
- **WHEN** the first real run and the next Monday come
- **THEN** none of them is sent

### Requirement: The headings of the calendar emails

A right-away email (S1, S2, removed) SHALL have its heading only, with no line on why it did not wait for Monday. The weekly email's heading SHALL be "New events this week"; its subject ("This week in your calendars: …") and count subline stay. S1 and S2 SHALL name in their reason the one calendar their heading and "Unsubscribe from" name. The combined email keeps its words.

#### Scenario: The weekly heading

- **WHEN** a Monday email goes
- **THEN** its subject starts "This week in your calendars:" and its heading reads "New events this week"

### Requirement: The reason names the calendars of this email

In the weekly email, the sentence that says why the member gets it SHALL name only the calendars that brought something into that email: up to 3 in full ("the Neurotech, Lisbon and Berlin calendars"), from 4 on the first 2 and "and N other calendars". It SHALL say "You're subscribed to", also to an owner. A calendar the reader may not open SHALL be neither named nor counted.

#### Scenario: Four calendars

- **GIVEN** a weekly email whose events came through Neurotech, Lisbon, Berlin and AI
- **WHEN** it goes
- **THEN** it reads "You're subscribed to the Neurotech, Lisbon and 2 other calendars"

#### Scenario: A followed calendar with nothing this week

- **GIVEN** a member who follows Lisbon, Berlin and Neurotech
- **WHEN** only Lisbon has a new event this week
- **THEN** the email reads "You're subscribed to the Lisbon calendar"

### Requirement: A place that reads the same is no change in an email

An edit after which the place reads the same in an email ("1 Market St" to "1 Market St, San Francisco") SHALL be no place change for the emails. The scan's rule and the in-app notice stay as they are.

#### Scenario: Only the city added to the address

- **GIVEN** an event at "1 Market St" in San Francisco
- **WHEN** its address becomes "1 Market St, San Francisco"
- **THEN** no calendar email tells it

### Requirement: A new place reads differently from the old one

A place SHALL be written as the venue, then the city unless the venue already names it as whole words, with any separator ("1 Market St, San Francisco", "Dubai - United Arab Emirates"; never "…, San Francisco, San Francisco"). In the weekly and combined lists a new place SHALL show the city, and the whole place when the city stayed the same (never "San Francisco (was San Francisco)").

#### Scenario: A new street in the same city

- **GIVEN** an event that moves from 500 Howard St to 1 Market St, both in San Francisco
- **WHEN** the Monday email lists it
- **THEN** it reads "1 Market St, San Francisco (was 500 Howard St, San Francisco)"

#### Scenario: An address that names the city

- **GIVEN** an event whose address is "1 Market St, San Francisco" in San Francisco
- **WHEN** a new-place email tells it
- **THEN** the card and the preview text name San Francisco once per place

### Requirement: An email names only calendars the reader can open

An email SHALL name a calendar only when the reader can open it now: their own, or one that is not private. Focus areas and cities can always be named. A follower of a calendar made private again SHALL get no email through it.

#### Scenario: Made private

- **GIVEN** a follower of a shared calendar
- **WHEN** its owner makes it private before the email goes
- **THEN** the follower gets nothing, and the owner's email names it

### Requirement: Each calendar email goes at most once

Each email SHALL be claimed (member and send key, unique) right before it is sent, one at a time. An error on one email SHALL not stop the others; before SES was called it frees that email. A row left `CLAIMED`, by a crash or an SES error that may mean it was sent, SHALL count as sent: its items are never sent again. Only an error SES surely did not take SHALL be tried again, 3 times in a run; after that the row is `FAILED`, its items open again and its key is freed for up to 3 runs. When the `FAILED` write meets a database error, it SHALL be tried again, 3 times; each try SHALL change only a row that is still `CLAIMED`, so a key is never renamed twice. When every try fails, the run SHALL try the same write once more after its other emails, so the count of failed runs stays; after that the row stays `CLAIMED`: lost, never sent twice.

#### Scenario: Two runs at once

- **WHEN** two pods run the job at the same time
- **THEN** one email goes

#### Scenario: A database error on one email

- **GIVEN** four members are due an email
- **WHEN** a database call fails for the first one
- **THEN** the other three are sent in the same run

#### Scenario: SES refused it and the FAILED write fails

- **GIVEN** SES refused an email 3 times
- **WHEN** the database write that marks it `FAILED` fails
- **THEN** the write is tried again, and the next run sends the email once

#### Scenario: SES may have it

- **WHEN** SES gives an error that may mean it took the email
- **THEN** the row stays `CLAIMED` and the email is never sent again

### Requirement: A claim takes all of its email's items

The claim of an email SHALL take every item the plan put in it, or nothing: when another run closed or held one of them since the plan, the claim is undone and a later run plans again. A right-away email SHALL never take an item held for the combined email.

#### Scenario: A run still sending while another holds its items

- **GIVEN** a right-away run is still sending, with two more of a member's emails planned
- **WHEN** another run uses the member's last right-away places for sooner events and holds those two
- **THEN** the first run does not send them, and the combined email tells each of them once

#### Scenario: An item closed between the plan and the claim

- **WHEN** another run closes one item of a planned combined email before it is claimed
- **THEN** that email is not sent, its items stay open, and the next hourly run sends the rest

### Requirement: Calendar email settings

`GET` and `PUT v1/notification/settings/:memberUid/calendar-update-emails` SHALL be for the member themself only (403 for anyone else, admins too). `GET` answers `{ memberUid, calendarUpdateEmailsEnabled, calendars }`, the calendars the member can open in "Your calendars" order. `PUT` takes `calendarUpdateEmailsEnabled`, `all` or `calendars` and answers the same body; a calendar not listed is a 400.

#### Scenario: Another member

- **WHEN** a member or an admin reads another member's settings
- **THEN** the answer is 403 and nothing is read

### Requirement: The signed links of a calendar email

`POST v1/calendar-update-emails/read`, `/stop` and `/resume` SHALL take a signed token for one calendar or for all. `read` changes nothing. A calendar stop sets it off and keeps the old frequency, which resume restores (weekly if none); the all stop turns calendar emails off and keeps each frequency. A calendar resume SHALL never turn the member-wide switch on. 400, 401 or 404: the link is invalid.

#### Scenario: Mail scanner

- **WHEN** a mail scanner opens the stop link
- **THEN** the page's `read` call changes nothing

### Requirement: Calendar emails are not activation emails

Calendar emails SHALL not count toward, nor be held back by, the activation emails' 7-day gap, and SHALL write no activation send.

#### Scenario: After an activation email

- **GIVEN** a member got an activation email yesterday
- **WHEN** an event due right away is added
- **THEN** the calendar email goes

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

The weekly email of a Monday SHALL tell only events with an item written before that Monday 08:00 in the member's zone; an event with later items only waits for the next Monday. The weekly email SHALL tell each event as the last scan recorded it, and SHALL take that event's items up to that scan, also from after 08:00: next Monday tells only what the scan recorded after the email. An event that a scan changed after that read, or that is shown now and not in the record (or the reverse), SHALL wait for the next email. When the last scan is more than 30 minutes old, the next scan refills the record with no change, so the weekly email SHALL tell each event as it is now.

#### Scenario: After a quiet week

- **GIVEN** nothing came in a week
- **WHEN** an event is added on Monday at 11:00 the member's time
- **THEN** no weekly email goes that day; it is in the next Monday's

#### Scenario: A late weekly email

- **GIVEN** an event moved last week, and it moves again on Monday at 10:00 the member's time
- **WHEN** the weekly email goes at 11:00 with the new date
- **THEN** next Monday's email does not tell that move again; a move after 11:00 is in it

#### Scenario: A change the scan has not recorded yet

- **WHEN** an event moves just before the late weekly email, and no scan recorded it yet
- **THEN** that email does not tell the move, and next Monday's email tells it once

#### Scenario: No scan for more than 30 minutes

- **GIVEN** the scans stopped, and an event moved after the last scan
- **WHEN** the late weekly email goes before the next scan
- **THEN** it tells the new date, and the refill scan after it does not tell the move again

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

### Requirement: A long gap gives no backlog

A real run more than 3 days after the last real run (`lastRunAt`; a dry run does not count) SHALL close the open items of both lanes, but those written in the last 10 minutes.

#### Scenario: Off for five weeks

- **GIVEN** items were open when the emails were switched off for five weeks
- **WHEN** they are switched on again
- **THEN** none of those items is sent; a new event found a minute before is

### Requirement: The start lines of the calendar emails

Each process SHALL log the mode of the calendar emails (off, dry run, on, or on with previews only) once, when a run first sees it, and again only if it changes. After the first real run commits, it SHALL log "Calendar emails: first real run, sending starts now, N open items closed", where N counts each item closed by that run once. Later runs SHALL log neither. No start line names a member or an address.

#### Scenario: Previews only

- **GIVEN** the email is on and `IS_EMAIL_ENABLED` is not `true`
- **WHEN** a process runs the jobs
- **THEN** it logs "Calendar emails: mode on, IS_EMAIL_ENABLED is not true: previews only, no SES" once

#### Scenario: Switch-on

- **GIVEN** a process ran in a dry run, and the scan wrote 2 items
- **WHEN** the email is switched on and the jobs run three times
- **THEN** the log has "mode dry run (nothing is sent)", "mode on" and "first real run, sending starts now, 2 open items closed", each once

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

### Requirement: A preview of calendar emails for QA

`POST /v1/service/calendar-emails/preview` SHALL answer the calendar emails that 1 to 20 members would get, rendered, as of `at` when given and else now. It SHALL use the plans, recipient rules and rendering of a real run.

#### Scenario: A weekly email on any day

- **WHEN** `at` is the member's next Monday 08:05 and a new event waits for them
- **THEN** the answer has their weekly email

#### Scenario: The same email as the real one

- **WHEN** a preview is followed by a real run at the same time
- **THEN** the subject, HTML and text are the same but for the tokens of the stop links

#### Scenario: Nothing to get

- **WHEN** a member has nothing to get, or subscribed only before the first real run
- **THEN** the list has no email for them

#### Scenario: A private calendar

- **WHEN** a calendar was made private
- **THEN** only its owner's email names it

### Requirement: The preview is off by default and needs the service secret

The preview route SHALL answer 404, as an unknown route does, unless `EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED` is exactly `true`. It SHALL need the internal service secret. The variable MUST NOT be set on prod: the emails hold names of private calendars and live signed stop links.

#### Scenario: Off

- **WHEN** the variable is unset or `True`
- **THEN** the route answers 404, with or without the secret

#### Scenario: No secret

- **WHEN** it is on and the secret is missing or wrong
- **THEN** the route answers 401

#### Scenario: A bad body

- **WHEN** the body has 21 uids, a uid with other characters than letters, digits, `_` and `-`, a time without an offset, a date that does not exist, a year outside 2000 to 2100, or an unknown key
- **THEN** the route answers 400

### Requirement: The preview only reads

The preview SHALL take no lock, claim no email, close or hold no item, change no run state and call no email service. It SHALL run in a read-only transaction and log one line with counts only.

#### Scenario: Before and after

- **WHEN** a preview shows right-away, combined or weekly emails
- **THEN** every table is as it was, and the next real run sends the same emails
