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

### Requirement: JA-2. An alert with a seniority looks back 14 days at most

A digest SHALL have the roles published since the last email of the alert, or since the alert was made if there was none. For an alert with a seniority it SHALL have none older than 14 days.

#### Scenario: The first email of an old alert

- **GIVEN** an alert with "Senior" that is 200 days old and never had an email
- **WHEN** the next import of roles is finished
- **THEN** the email has the matching roles of the last 14 days only, and none is sent if there are none
