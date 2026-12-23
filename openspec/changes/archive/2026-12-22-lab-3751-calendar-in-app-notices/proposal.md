## Why

Members subscribe to calendars to hear about new events and changes, and the pages will promise it (LAB-3705). Nothing tells them today: no history of event changes exists, about 15 paths write events, and a renamed gathering changes its events without touching their rows.

## What Changes

- A scan every minute compares events with a stored snapshot and finds new, updated (date, time, place) and removed ones. It waits until an edit is 2 minutes old, and refills silently on the first run and after a gap of over 30 minutes.
- In-app notices (category `EVENT`) to followers and owners of matching calendars: one per change and member, 5 a day, then one summary.
- No notice names a calendar.
- A deleted or rejected event is told as removed from Events, never as cancelled (events have no such state), and not at all while a copy with the same name and start date is shown.
- An owner is subscribed to their own calendar by default and can turn it off and on through the follow routes, which answered 404 before. `isFollowed` is true for a subscribed owner.
- Off by default: nothing runs while `EVENT_CALENDAR_IN_APP_ENABLED` is not `true`. No email.

## Capabilities

### Modified Capabilities

- `event-calendars`: the change scan, the in-app notices, and an owner's subscription to their own calendar.

## Impact

- Migration `20261223110000_event_calendar_notices` (first named `20261222190000_...`, renamed to sort after LAB-3740), additive: `PLEventCalendarSnapshot`, `PLEventCalendarChange`, `PLEventCalendarNotice`, `PLEventCalendarScanState`, and `PLEventCalendar.ownerNotified` (default true).
- `apps/web-api/src/pl-events`: `pl-event-calendar-changes.ts`, `-notice.ts`, `-recipients.ts`, `-scan.service.ts`, `-scan.job.ts`, `pl-event-calendars.service.ts`.
- Frontend: Subscribe on an owner's own calendar, from `isFollowed`.
