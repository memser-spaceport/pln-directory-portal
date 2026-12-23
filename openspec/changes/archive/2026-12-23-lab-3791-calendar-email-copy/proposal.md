## Why

The calendar email copy review (LAB-3791, Figma 13642:995; Anuj's comments, decisions confirmed by Vova on 2026-12-23) is a release blocker. The right-away emails explained why they did not wait for Monday, the weekly heading repeated the subject, and the weekly reason sentence named calendars the member follows that brought nothing into that email. The env seed proof showed "San Francisco (was San Francisco)" for a new street and "1 Market St, San Francisco, San Francisco". The second backend review found that removals were listed with no upper limit (LOW).

## What Changes

- S1, S2 and the removed-event email have the heading only: no "This one's soon, so we didn't wait for Monday's email." and no "It was planned for …" line (the removed email's line is an extra beyond the ticket).
- S3: the heading is "New events this week"; the subject "This week in your calendars: …" and the count subline stay. Its reason sentence names only the calendars that brought something into this email: up to 3 in full, from 4 on "the A, B and N other calendars". It says "You're subscribed to", also to an owner, as on develop and in Figma. "Change frequency" stays and opens Email preferences (`/settings/email#event-calendars`).
- S1 and S2 keep their reason sentence (the one calendar the heading names). The combined "More from your calendars" email is out of scope and keeps its words; only the shared list rows (place fix, 10-row cap) change there.
- Place words: a venue that already names the city as whole words, with any separator, does not get it again ("1 Market St, San Francisco", "Dubai - United Arab Emirates"), an edit after which the place reads the same ("1 Market St" to "1 Market St, San Francisco") is no place change for the emails (the in-app notice still says "has a new place", with no old value), and a weekly or combined row for a new street in the same city shows the whole place, never "San Francisco (was San Francisco)". The new-place preview text says "It was online" or "It was at …" by the old place, not the new one.
- The weekly and combined emails list at most 10 rows in all, removals included: removals first, then new events, then updates; the rest, removals too, go into "And N more" (60 removed rows made 111 KB, past the about 102 KB at which Gmail clips the email and hides its unsubscribe link).
- The words that changed in review are in one constant, `CALENDAR_EMAIL_COPY`.
- A test pins that the weekly email leaves out an event that is over by Monday, also one a right-away email told, and one that the rows shown plus "And N more" are the counts of the subline, for 0, 9, 10, 11 and 60 removals with and without other changes.

## Capabilities

### Modified Capabilities

- `event-calendars`: the calendar emails.
- Start lines (the lead's OK): once per process the mode (off / dry run / on, and "previews only" while `IS_EMAIL_ENABLED` is off), and after the first real run "Calendar emails: first real run, sending starts now, N open items closed". Counts only.

## Impact

- No migration, no new route, no new env variable. Only email words change.
