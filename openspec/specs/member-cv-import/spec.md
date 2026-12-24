# member-cv-import Specification

## Purpose

The parse of a member's uploaded CV into a proposal of jobs, skills, role and location (`POST /v1/members/:uid/cv-imports`, `GET /v1/members/:uid/cv-imports/latest`). The member reviews the proposal before the import into the profile. An admin can have stored CVs read again (`POST /v1/admin/cv-imports/reparse`). The parse is also the source of the AI summary of a candidate (`candidate-ai-summaries`).

## Requirements

### Requirement: CV-0. The parse uses Claude Sonnet 5.5

Each parse SHALL use the Anthropic provider with `claude-sonnet-5-5`. It SHALL NOT follow `AI_PROVIDER`, `MEMBER_CV_PARSE_AI_PROVIDER`, `CLAUDE_MODEL` or `GEMINI_MODEL`.

#### Scenario: The global provider is Gemini

- **GIVEN** `AI_PROVIDER` is `gemini`
- **WHEN** a CV is parsed
- **THEN** the call uses `claude-sonnet-5-5`

### Requirement: CV-1. The model returns the list of jobs

The schema sent to the model SHALL mark every field as required, at the top level and in each job, and nullable where the CV may not have the value. An answer without the list of jobs SHALL be an invalid answer. It SHALL NOT be read as an empty list. The stored payload and the API keep their shape: a missing text is stored as an empty string.

#### Scenario: The model leaves out the jobs

- **GIVEN** a CV with a job
- **WHEN** the model answers twice with no `experiences` field
- **THEN** the import is `FAILED` with `PARSE_FAILED`, not `NOTHING_FOUND`

#### Scenario: A job without a description

- **GIVEN** a CV with one job that has a title, a company and "2023-05 - present"
- **WHEN** the model returns the job with a null description
- **THEN** the import is `SUCCEEDED` and the job has an empty description

### Requirement: CV-2. A second read before nothing is found

When the text has at least 40 letters and a read gives no job to keep, whatever its skills, the system SHALL read the CV once more, and the prompt SHALL say that the first read found no job. It SHALL also read once more after an invalid answer. An API error that may pass (CV-7) SHALL NOT use up the second read. The limits of CV-5 come first.

#### Scenario: The second read finds the job

- **GIVEN** a CV of 86 characters with one job
- **WHEN** the first read gives an empty list and the second one gives the job
- **THEN** the import is `SUCCEEDED` with that job

#### Scenario: A CV without jobs

- **GIVEN** a portfolio text with no jobs
- **WHEN** both reads give an empty list
- **THEN** the import is `NOTHING_FOUND` after 2 model calls

#### Scenario: Almost no text

- **GIVEN** a PDF whose text is a page number and a name
- **WHEN** the first read gives an empty list
- **THEN** the import is `NOTHING_FOUND` after 1 model call

#### Scenario: The first read fails and the second one is empty

- **GIVEN** a readable CV
- **WHEN** the first read gives an invalid answer and the second one gives an empty list
- **THEN** the import is `NOTHING_FOUND` after 2 model calls

#### Scenario: An API error before two empty lists

- **GIVEN** a readable CV
- **WHEN** the API answers 503, and then two reads give an empty list
- **THEN** the import is `NOTHING_FOUND` after 3 model calls

### Requirement: CV-5. At most 4 model calls, and the last one decides

The system SHALL make at most 4 model calls per import, over all paths. The AI SDK SHALL make no retries of its own. The last call SHALL decide the status: a job gives `SUCCEEDED`, no job gives `NOTHING_FOUND`, an error or an invalid answer gives `FAILED`.

#### Scenario: An empty list, then an API error

- **GIVEN** a readable CV
- **WHEN** the first read gives an empty list and each later call ends in a 503
- **THEN** the import is `FAILED` after 4 model calls

#### Scenario: Two API errors, an empty list, an API error

- **GIVEN** a readable CV
- **WHEN** the calls end in 503, 503, an empty list and 503
- **THEN** the import is `FAILED`, and there is no fifth call

### Requirement: CV-3. Incomplete jobs are dropped

A job without a title or without a company SHALL be dropped from the payload. The import into the profile skips such a job, a stored experience requires both, and the review card has no field to add them.

#### Scenario: One complete and one incomplete job

- **GIVEN** an answer with a complete job and a job with no company
- **WHEN** it is stored
- **THEN** the payload has the complete job only, and the log line has `jobsFound` 2 and `jobsKept` 1

### Requirement: CV-4. One log line per read

Each model call SHALL log one `cv parse:` line at the level `info` with the member uid, import uid, text length, model, attempt (the number of the call), kind (`first-read`, `second-read` or `api-retry`), outcome, jobs found, jobs kept, number of skills, finish reason and duration. A PDF that cannot be read SHALL log one line with attempt 0 and no kind.

#### Scenario: One job is found

- **GIVEN** a CV with one job
- **WHEN** the first read gives the job
- **THEN** there is one line with attempt 1, kind `first-read`, outcome `JOBS_FOUND`, `jobsFound` 1 and `jobsKept` 1

#### Scenario: A retry and a second read

- **WHEN** the calls end in a 503, an empty list and an empty list
- **THEN** there are three lines, with the attempts 1, 2 and 3 and the kinds `first-read`, `api-retry` and `second-read`

### Requirement: CV-6. A failed read is explained without any text

The line of a failed read SHALL also hold the name of the error and, when known, the HTTP status, the status word of the provider, the code of the error or its cause, and the length of the answer. The finish reason SHALL be logged also when the answer could not be used. No log line of the parse SHALL hold text of the CV, of the model or of an error message.

#### Scenario: Three kinds of invalid answer

- **WHEN** an answer has no list of jobs, is cut off, or is blocked for safety
- **THEN** the outcome is `INVALID_ANSWER` each time, and the finish reason is `stop`, `length` or `content-filter`

#### Scenario: The provider rejects the request

- **WHEN** the API answers 400 with a status word and a message
- **THEN** the line has `httpStatus` 400 and `providerStatus` `INVALID_ARGUMENT`, and not the message

#### Scenario: Saving the result fails

- **GIVEN** a parsed CV
- **WHEN** the database refuses the payload with an error that prints it
- **THEN** the log has the name of the error and no text of the CV

### Requirement: CV-7. Three tries when the API fails

When a read ends in an API error that may pass, the system SHALL try the same read again with the same prompt, after 2 seconds and then after 5 seconds, so at most 3 tries per read. The second read has its own tries. The limits of CV-5 come first.

#### Scenario: The third try finds the job

- **WHEN** the calls end in 503, 503 and one job
- **THEN** the import is `SUCCEEDED`, and the calls started at 0, 2 and 7 seconds

#### Scenario: Three API errors

- **WHEN** the first three calls end in a 503
- **THEN** the import is `FAILED` after 3 model calls

### Requirement: CV-8. Only errors that may pass are tried again

These errors may pass, and SHALL be tried again: HTTP 408, 429, and 500 and up except 501, when the AI SDK marks them as retryable; no connection; a connection that is lost inside the answer; and a call that is stopped after 30 seconds, which is logged with the code `MODEL_TIMEOUT`. Any other error SHALL end the import with no retry, such as 501, another 4xx status or a prompt that was blocked for safety.

#### Scenario: The connection is lost inside the answer

- **WHEN** the API starts an answer with status 200 and the connection is reset before its end
- **THEN** the same read is tried again

#### Scenario: One call hangs

- **WHEN** the first call gives no answer in 30 seconds, and the next one gives a job
- **THEN** the import is `SUCCEEDED` after 2 model calls, and the second one started at 32 seconds

#### Scenario: Two calls hang

- **WHEN** the first two calls give no answer in 30 seconds
- **THEN** the import is `FAILED` after 62 seconds and 2 model calls, and does not stay `PROCESSING`

#### Scenario: The model is overloaded

- **WHEN** the API answers 529 and the AI SDK marks it as retryable
- **THEN** the same read is tried again

#### Scenario: A rejected request

- **WHEN** the API answers 400, 401, 403, 409 or 501
- **THEN** the import is `FAILED` after 1 model call

### Requirement: CV-9. No model call starts after 40 seconds

No call SHALL start later than 40 seconds after the start of the parse, the wait before the call included. When there is no time left, the import SHALL end at once, without the wait. A call that has started may still run its 30 seconds (CV-8), so it can end after the web app stopped waiting; its result is saved. The web app stops waiting 60 seconds after the member picks the file: the other 20 seconds are for the upload, the last call and the poll.

#### Scenario: No time for a retry

- **WHEN** a call ends in a 503 after 39 seconds
- **THEN** the import is `FAILED` at once, because the retry would start at 41 seconds

#### Scenario: No time for a second read

- **WHEN** the first read gives an empty list after 41 seconds
- **THEN** the import is `NOTHING_FOUND` after 1 model call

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
