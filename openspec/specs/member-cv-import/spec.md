# member-cv-import Specification

## Purpose

The parse of a member's uploaded CV into a proposal of jobs, skills, role and location (`POST /v1/members/:uid/cv-imports`, `GET /v1/members/:uid/cv-imports/latest`). The member reviews the proposal before the import into the profile. The parse is also the source of the AI summary of a candidate (`candidate-ai-summaries`).

## Requirements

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

When the text has at least 40 letters and a read gives no job to keep, whatever its skills, the system SHALL read the CV once more, and the prompt SHALL say that the first read found no job. It SHALL also read once more after an invalid answer, or after an API error that may pass (a 2 second wait, the same prompt).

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

### Requirement: CV-5. At most 2 model calls, and the last one decides

The system SHALL make at most 2 model calls per import, the retries of the AI SDK included. The last read SHALL decide the status: a job gives `SUCCEEDED`, no job gives `NOTHING_FOUND`, an error gives `FAILED`.

#### Scenario: An empty list, then an API error

- **GIVEN** a readable CV
- **WHEN** the first read gives an empty list and the second one ends in an API error
- **THEN** the import is `FAILED`, and there is no third call

### Requirement: CV-3. Incomplete jobs are dropped

A job without a title or without a company SHALL be dropped from the payload. The import into the profile skips such a job, a stored experience requires both, and the review card has no field to add them.

#### Scenario: One complete and one incomplete job

- **GIVEN** an answer with a complete job and a job with no company
- **WHEN** it is stored
- **THEN** the payload has the complete job only, and the log line has `jobsFound` 2 and `jobsKept` 1

### Requirement: CV-4. One log line per read

Each read SHALL log one `cv parse:` line at the level `info` with the member uid, import uid, text length, model, attempt, outcome, jobs found, jobs kept, number of skills, finish reason and duration. A PDF that cannot be read SHALL log one line with attempt 0. No log line of the parse SHALL hold text of the CV or of the model, and an error SHALL be logged by its name and code only.

#### Scenario: Saving the result fails

- **GIVEN** a parsed CV
- **WHEN** the database refuses the payload with an error that prints it
- **THEN** the log has the name of the error and no text of the CV
