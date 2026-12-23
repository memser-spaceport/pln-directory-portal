## Why

Members will get in-app notices about new and changed events in their calendars (LAB-3751). The backend has to know which events a calendar holds, and today only the frontend does: the backend stores the filters and never evaluates them. The pages also need to know whether notices are on, so that they never promise one that is not sent.

## What Changes

- A pure matcher in `libs/contracts` decides whether an event is in a calendar, by the rules of the calendar page: values in one list are OR, lists are AND, letter case is ignored. A followed focus area or city becomes the filters of that one value.
- One table of cases (`pl-event-calendar-match.cases.json`) is kept in the backend and the frontend repo, and each runs its own matcher on it, so a rule changed on one side fails a test.
- `GET /v1/irl/calendar-notifications` answers `{ inApp, email }`, for anyone, from two env switches that are off by default.
- The event list query (`GET /v1/irl/events`) is not reused: its host filter reads the main host only and its tag filter is case-sensitive.
- Nothing is sent yet. No migration.

## Capabilities

### Modified Capabilities

- `event-calendars`: the backend evaluates a calendar's filters for notifications; a public route tells the pages which notifications are on.

## Impact

- `libs/contracts/src`: `pl-event-calendar-match.ts`, `pl-event-calendar-match.cases.json`, the calendars contract and schema.
- `apps/web-api/src/pl-events`: `pl-event-calendar-notifications.constants.ts`, `pl-event-calendars.controller.ts`.
- Env: `EVENT_CALENDAR_IN_APP_ENABLED`, `EVENT_CALENDAR_EMAIL_ENABLED`.
- Frontend: reads the switches, treats any failure as off, and copies the case table.
