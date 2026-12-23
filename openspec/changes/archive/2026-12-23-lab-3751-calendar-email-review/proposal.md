## Why

The backend review of the calendar emails (LAB-3751) found that a run with many members ran out of memory, an error on one email stopped the run, the member's zone was guessed by an offset that moves with summer time, and some emails told the wrong thing or nothing.

## What Changes

- Each distinct change is matched once at send time (2,000 members x 20 events: 377 MB peak instead of out of memory at 4 GB).
- Each email is claimed right before it is sent; an error on one email does not stop the others, and before SES it frees that email.
- The member's zone comes from the nearest zone point and the member's country.
- Monday also tells events of "As it happens" calendars that no right-away email told, takes only items written before 08:00 local, and lists at most 10 events (also the combined email).
- A real run more than 3 days after the last one closes the open items; a dry run does not count as a run.
- An event the member never heard of is told as new; the words of a time change and of "is the same" are fixed; the "Change frequency" link has its query before the anchor.
- The combined email does not name calendars set to off.
- A stop link of a calendar made private that the member still follows is stored, unnamed.
- A dry run before the first real run logs what old subscriptions would bring.

## Capabilities

### Modified Capabilities

- `event-calendars`: the calendar emails.

## Impact

- No migration, no new route, no new env variable. The calendar email log lines are written at info level, so winston keeps them.
