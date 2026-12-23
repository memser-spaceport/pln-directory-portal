## ADDED Requirements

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
