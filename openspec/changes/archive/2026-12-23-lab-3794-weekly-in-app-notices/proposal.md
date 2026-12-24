## Why

Calendar in-app notices fired for every qualifying change, with only a daily cap. Anuj agreed to the calendar email schedule for in-app notices (LAB-3794) so later changes wait for Monday and only soon events interrupt.

## What Changes

- A soon change still gets an individual in-app notice, by the email cutoff: next Monday 08:00 in the member zone.
- A later change waits for one Monday in-app summary, "New events this week".
- Who is told, which edits count, and the calendar emails stay as they are.

## Capabilities

### Modified Capabilities

- `event-calendars`: in-app notice cadence.

## Impact

- Migration `20261223210000_event_calendar_weekly_notices`: `PLEventCalendarWeeklyItem`.
- Scan claim, Monday send, notice copy, scan tests, `docs/EVENTS.md`.
