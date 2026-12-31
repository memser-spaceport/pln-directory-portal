# job-alerts Specification

## Purpose

How a member's saved job alert is read and matched with new roles for the alert emails (LAB-3838).

## Requirements

### Requirement: JA-1. A stored seniority is read as the value of the board

An alert can hold a short seniority label ("Senior"). The alert emails, the confirmation email and the API answers SHALL read it as the board's value ("Senior (L4)"), by one function. A created or changed alert SHALL be stored with the board's values, so that both forms give one hash. A value that the board does not know SHALL stay as it is. Reading SHALL NOT change the stored row.

#### Scenario: An alert with a short label

- **GIVEN** an alert with the seniority "Senior"
- **WHEN** a role with "Senior (L4)" is published
- **THEN** the member gets it in the next alert email, and the job board shows the alert with "Senior (L4)"

### Requirement: JA-2. Roles with the other form of a level go back 14 days at most

A digest SHALL have the matching roles published since the last email of the alert, or since the alert was made if there was none. A role whose stored seniority is not among the values stored in the alert (the other form of the level) SHALL be left out when it was published more than 14 days ago. A role with a value that the alert has SHALL have no such limit.

#### Scenario: The first email of an old alert

- **GIVEN** an alert with "Senior" that is 200 days old and never had an email
- **WHEN** the next import of roles is finished
- **THEN** the email has the matching roles with "Senior (L4)" of the last 14 days only, and none is sent if no role is left

#### Scenario: A role that starts to match late

- **GIVEN** an alert with "Senior (L4)" and its last email 25 days ago
- **WHEN** a role with "Senior (L4)", published 20 days ago, gets a category that the alert has
- **THEN** the next email has that role

### Requirement: JA-3. Who gets a digest

A stopped alert SHALL get no digest. An alert that cannot be read SHALL be skipped, and the others SHALL get theirs.

#### Scenario: One broken alert

- **WHEN** one stored alert cannot be read
- **THEN** all other alerts of the run get their emails
