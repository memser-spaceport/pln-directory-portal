## MODIFIED Requirements

### Requirement: Each calendar email goes at most once

Each email SHALL be claimed (member and send key, unique) right before it is sent, one at a time. An error on one email SHALL not stop the others; before SES was called it frees that email. A row left `CLAIMED`, by a crash or an SES error that may mean it was sent, SHALL count as sent: its items are never sent again. Only an error SES surely did not take SHALL be tried again, 3 times in a run; after that the row is `FAILED`, its items open again and its key is freed for up to 3 runs. When the `FAILED` write meets a database error, it SHALL be tried again, 3 times; each try SHALL change only a row that is still `CLAIMED`, so a key is never renamed twice. When every try fails, the run SHALL try the same write once more after its other emails, so the count of failed runs stays; after that the row stays `CLAIMED`: lost, never sent twice.

#### Scenario: SES refused it and the FAILED write fails

- **GIVEN** SES refused an email 3 times
- **WHEN** the database write that marks it `FAILED` fails
- **THEN** the write is tried again, and the next run sends the email once

#### Scenario: SES may have it

- **WHEN** SES gives an error that may mean it took the email
- **THEN** the row stays `CLAIMED` and the email is never sent again

### Requirement: Monday takes what came before 08:00

The weekly email of a Monday SHALL tell only events with an item written before that Monday 08:00 in the member's zone; an event with later items only waits for the next Monday. The weekly email SHALL tell each event as the last scan recorded it, and SHALL take that event's items up to that scan, also from after 08:00: next Monday tells only what the scan recorded after the email. An event that a scan changed after that read, or that is shown now and not in the record (or the reverse), SHALL wait for the next email. When the last scan is more than 30 minutes old, the next scan refills the record with no change, so the weekly email SHALL tell each event as it is now.

#### Scenario: A late weekly email

- **GIVEN** an event moved last week, and it moves again on Monday at 10:00 the member's time
- **WHEN** the weekly email goes at 11:00 with the new date
- **THEN** next Monday's email does not tell that move again; a move after 11:00 is in it

#### Scenario: A change the scan has not recorded yet

- **WHEN** an event moves just before the late weekly email, and no scan recorded it yet
- **THEN** that email does not tell the move, and next Monday's email tells it once

#### Scenario: No scan for more than 30 minutes

- **GIVEN** the scans stopped, and an event moved after the last scan
- **WHEN** the late weekly email goes before the next scan
- **THEN** it tells the new date, and the refill scan after it does not tell the move again
