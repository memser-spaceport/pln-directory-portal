## REMOVED Requirements

### Requirement: Filters are stored and guarded, not evaluated

**Reason**: The backend now evaluates a calendar's filters for notifications (LAB-3751).

**Migration**: How filters are stored and guarded does not change: see "Filters are stored and guarded". The frontend still counts and lists a calendar's events.

## ADDED Requirements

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

`GET /v1/irl/calendar-notifications` SHALL answer 200 `{ inApp, email }` to anyone, signed in or not. `inApp` SHALL be true only when `EVENT_CALENDAR_IN_APP_ENABLED` is `true`, and `email` only when `EVENT_CALENDAR_EMAIL_ENABLED` is `true` and `inApp` is true; letter case and spaces around the value are ignored. Both are off by default. The answer SHALL carry `Cache-Control: no-store` and skip the response cache.

#### Scenario: Default

- **GIVEN** neither variable is set
- **WHEN** a signed-out visitor reads the route
- **THEN** the answer is `{ inApp: false, email: false }`

#### Scenario: Email without in-app

- **GIVEN** `EVENT_CALENDAR_EMAIL_ENABLED` is `True` and `EVENT_CALENDAR_IN_APP_ENABLED` is not set
- **WHEN** the route is read
- **THEN** `email` is false
