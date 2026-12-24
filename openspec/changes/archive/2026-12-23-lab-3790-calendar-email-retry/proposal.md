## Why

Two faults in the calendar emails (LAB-3790). A weekly email that went late on Monday told each event as it was then, but kept the event's items from after 08:00 open, so next Monday told the same change again. When SES surely refused an email and the database write that marks it `FAILED` failed, the row stayed `CLAIMED` and the email was never tried again.

## What Changes

- A weekly email tells each event as the last scan recorded it (`PLEventCalendarSnapshot`), not as it is now, and closes the event's items up to that scan, also from after 08:00. An event with later items only still waits for next Monday.
- An event that a scan changed after that read, or that is shown now and not recorded (or the reverse), waits for the next email. The right-away and combined emails do not change.
- When the last scan is more than 30 minutes old (`CALENDAR_SCAN_MAX_GAP_MS`), the weekly email tells each event as it is now. The next scan refills the record with no change, so the email does not miss a change from the gap.
- The `FAILED` write is tried again on a database error, 3 times. Each try reads the row and changes it only when it is still `CLAIMED`, so a commit that the caller did not see does not rename the key twice.
- When every try fails, the run tries the same write once more after its other emails, so the count of failed runs stays. After that the row stays `CLAIMED`. Release (an error before SES) changes only a row that is still `CLAIMED`.
- An error that may mean SES took the email still keeps the row `CLAIMED`.

## Capabilities

### Modified Capabilities

- `event-calendars`: the calendar emails.

## Impact

- No migration, no new route, no new env variable.
- Limit: when the process stops after an SES refusal and before the `FAILED` write, or the database refuses all 6 tries, the row stays `CLAIMED` and its email is lost, never doubled. There is no durable SES receipt to tell a refusal apart later.
- The weekly email can be up to one scan (about 1 to 3 minutes) behind the event page.
