## ADDED Requirements

### Requirement: CV-10. An admin can have stored CVs read again

`POST /v1/admin/cv-imports/reparse` SHALL be for Directory Admins only, by the admin rule of the member CV routes. It SHALL be a dry run unless `dryRun` is `false`. A real run SHALL name its scope in `memberUids`, a list of uids or the word `all`. `batchSize` is 3 unless given, and at most 5. It selects the imports that are `NOTHING_FOUND`, or `FAILED` with `PARSE_FAILED`, of members who are not deleted or rejected.

#### Scenario: Not an admin

- **WHEN** another signed-in member sends any body
- **THEN** the answer is 403

#### Scenario: A real run without a scope

- **WHEN** an admin sends `dryRun: false` and no `memberUids`
- **THEN** the answer is 400, and nothing is read

#### Scenario: A dry run

- **WHEN** an admin sends an empty body
- **THEN** the answer has the number of CVs by status, the skipped ones (deleted member, rejected member, no file in the storage), the ones already re-read, and an estimate of calls and cost
- **AND** nothing is changed, and the model is not asked

#### Scenario: Other imports

- **GIVEN** imports that are `SUCCEEDED`, `PROCESSING` or `FAILED` with `UNREADABLE_PDF`
- **WHEN** an admin runs `all`
- **THEN** they are not read

### Requirement: CV-11. No stored CV is re-read twice

Before a re-read the system SHALL claim the import: it sets `reparsedAt` only where it is null, and skips the CV when another request was first. A read that ends with an answer of the model SHALL keep the claim, and so SHALL a missing or broken file. A new upload SHALL clear it. With `retryClaimed` and a list of uids, a claim older than 2 minutes SHALL be given back first.

#### Scenario: Two requests at once

- **WHEN** two admins run `all` at the same time
- **THEN** each CV is read by one of them

#### Scenario: The answers do not match the schema

- **WHEN** both reads give an invalid answer
- **THEN** the status stays, and the CV is not selected again

#### Scenario: A restart during a re-read

- **GIVEN** a CV that was claimed and not finished
- **WHEN** an admin does a dry run
- **THEN** it is in `alreadyReread`, and `retryClaimed` with its uid reads it again

### Requirement: CV-12. An error leaves the import as it was

The status SHALL NOT change during a re-read, and SHALL change only with an answer of the model. An API error, whether it may pass or not, or a storage or database error SHALL give the claim back, and the answer for that member is `TRY_AGAIN`. Such a CV goes to the end of the order. The batch SHALL stop after 2 such errors in a row.

#### Scenario: The API is overloaded

- **GIVEN** an import that is `NOTHING_FOUND`
- **WHEN** each try ends in a 503
- **THEN** it stays `NOTHING_FOUND`, `reparsedAt` is null, and the answer is `TRY_AGAIN`

#### Scenario: The member replaces or removes the CV meanwhile

- **WHEN** a re-read ends after the member uploaded a new CV or removed the old one
- **THEN** its result is dropped, and the answer is `CHANGED_BY_MEMBER`

### Requirement: CV-13. A re-read request ends before 60 seconds

CVs SHALL be read one after another, 2 seconds apart, inside the request. The times count from its start: no CV starts after 20 seconds, no model call starts after 40 seconds, and a call that is open at 50 seconds is stopped and counts as an API error. The limits of CV-5, CV-7 and CV-8 also apply. The download of a file is given 8 seconds. The answer SHALL say how many CVs of the scope remain.

#### Scenario: A late CV hangs

- **GIVEN** a CV that starts at 19 seconds
- **WHEN** its model calls hang
- **THEN** the request ends by 50 seconds, the claim is given back, and the status is unchanged

#### Scenario: Slow reads

- **WHEN** two CVs take until 20 seconds
- **THEN** no third one is started, and `stoppedBy` is `TIME`

### Requirement: CV-14. A re-read tells no text and changes no profile

The answer and the logs SHALL hold uids, statuses and counts only: no name, file name or text of a CV. A re-read SHALL NOT change the profile. A finished re-read SHALL tell the AI summaries once that the source changed.

#### Scenario: A CV gives jobs now

- **GIVEN** an import that is `NOTHING_FOUND`
- **WHEN** its re-read finds a job
- **THEN** the import is `SUCCEEDED` with the job, and the profile is as before

### Requirement: CV-15. A re-read that is cut short is no result

When there is no time for a second read that CV-2 asks for, the first one SHALL NOT be the result: the claim is given back, the status stays and the answer is `TRY_AGAIN`. The parse of an upload keeps the rule of CV-9.

#### Scenario: No time for the second read

- **GIVEN** a CV that starts at 19 seconds
- **WHEN** its first read gives an empty list or an invalid answer at 41 seconds
- **THEN** the answer is `TRY_AGAIN`, and a later request reads the CV again
