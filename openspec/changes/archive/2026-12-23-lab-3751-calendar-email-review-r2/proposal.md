## Why

The second backend review of the calendar emails (LAB-3751) found three faults that matter once the emails are on. A run still sending could send items that another run had held for the combined email, so the same event went twice and a member got more than 3 right-away emails a day (A). A change that waited for Monday under a weekly setting was lost when the member set the calendar back to "As it happens" (B). A removed event could hide behind "And N more", and the linked page does not show it (C).

## What Changes

- A claim takes every item its email planned, or nothing; a right-away email never takes a held item. A claim that finds an item closed or held since the plan is undone, and a later run plans again.
- Monday tells an "As it happens" calendar's change that came after the last right-away email, compared with what that email told: an update, not a new event. With nothing after it, Monday says nothing. An item held for the combined email goes only there.
- The weekly and combined emails list removed events first, all of them; new events and the other updates fill the rest of the 10 rows.

## Capabilities

### Modified Capabilities

- `event-calendars`: the calendar emails.

## Impact

- No migration, no new route, no new env variable. The email texts are unchanged; only which rows a list email shows changes.
