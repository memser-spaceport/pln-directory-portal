## Why

A weekly email that went late on Monday told each event as it was then, but kept the event's items from after 08:00 open (LAB-3790). Next Monday told the same change again.

## What Changes

- A weekly email tells each event as the last scan recorded it (`PLEventCalendarSnapshot`), not as it is now, and closes the event's items up to that scan, also from after 08:00. An event with later items only still waits for next Monday.
- An event that a scan changed after that read, or that is shown now and not recorded (or the reverse), waits for the next email. The right-away and combined emails do not change.
- When the last scan is more than 30 minutes old (`CALENDAR_SCAN_MAX_GAP_MS`), the weekly email tells each event as it is now. The next scan refills the record with no change, so the email does not miss a change from the gap.

## Capabilities

### Modified Capabilities

- `event-calendars`: the calendar emails.

## Impact

- No migration, no new route, no new env variable.
- The weekly email can be up to one scan (about 1 to 3 minutes) behind the event page.
