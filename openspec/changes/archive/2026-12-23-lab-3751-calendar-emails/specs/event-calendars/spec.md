## MODIFIED Requirements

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

### Requirement: Unfollow is idempotent and confirms nothing

`DELETE /v1/irl/calendar-follows?type=&value=` SHALL need a signed-in member, remove only the caller's follow, and answer 200 `{ following: false, type, value }` even when nothing was followed or the uid is unknown. Its query SHALL be validated like the follow body. It SHALL also remove the caller's email frequency for that calendar, so a new subscription starts weekly; deleting a calendar removes every member's frequency for it.

#### Scenario: Unknown calendar

- **WHEN** a member unfollows an unknown calendar uid
- **THEN** the answer is 200 with `following: false`

#### Scenario: Subscribing again starts weekly

- **GIVEN** a member set a city, or their own calendar, to off
- **WHEN** they unsubscribe and subscribe again
- **THEN** its email frequency is weekly

## ADDED Requirements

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

Each calendar of a member SHALL have a frequency: `WEEKLY` (no row), `INSTANT` ("As it happens": every new event and change right away, without the "didn't wait for Monday" line) or `OFF`. An event in several of the member's calendars SHALL be one email, with the highest frequency of them; the weekly email shows it only through weekly calendars.

#### Scenario: Two calendars

- **GIVEN** an event in a weekly city and an "As it happens" focus area
- **WHEN** it is added
- **THEN** one email goes right away, and the Monday email names only the city

### Requirement: Three right-away emails a day, then one combined email

A member SHALL get at most 3 right-away emails in their local day. Later ones SHALL be held, and the next hourly run SHALL send all held items as one combined email (`combined:<UTC hour>`). A held item with nothing left to tell is closed and logged; none is dropped silently.

#### Scenario: Five at once

- **WHEN** five events due right away are found at once
- **THEN** three go right away and the next hourly run sends one email with the other two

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

### Requirement: An email names only calendars the reader can open

An email SHALL name a calendar only when the reader can open it now: their own, or one that is not private. Focus areas and cities can always be named. A follower of a calendar made private again SHALL get no email through it.

#### Scenario: Made private

- **GIVEN** a follower of a shared calendar
- **WHEN** its owner makes it private before the email goes
- **THEN** the follower gets nothing, and the owner's email names it

### Requirement: Each calendar email goes at most once

Each email SHALL be claimed in the database (member and send key, unique) before SES is called. A row left `CLAIMED`, by a crash or an SES error that may mean it was sent, SHALL count as sent: its items are never sent again. Only an error SES surely did not take SHALL be tried again, 3 times in a run; after that the row is `FAILED`, its items open again and its key is freed for up to 3 runs.

#### Scenario: Two runs at once

- **WHEN** two pods run the job at the same time
- **THEN** one email goes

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
