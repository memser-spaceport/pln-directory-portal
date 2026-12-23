# member-sign-up Specification

## Purpose

How a self-service sign-up saves a new member, and what runs after it. The Telegram posts are in `member-sign-up-notifications`.

## Requirements

### Requirement: A sign-up is saved in one transaction

The system SHALL save the member, the Pending approval, the role, the work email, the team link and the project link of a self-service sign-up in one transaction. This applies to the Job Board sign-up, `POST /v1/participants-request/member` and the partner sign-up. When one of these cannot be saved, the system SHALL save none of them.

#### Scenario: The selected team does not exist

- **WHEN** a person signs up with a team uid that does not exist
- **THEN** the answer is 404 and no member is saved
- **AND** the person can sign up again with the same email

#### Scenario: The email already has an account

- **WHEN** a person signs up with the email of an existing member
- **THEN** the answer is 409 and nothing is saved

### Requirement: Follow-up steps run after the member is saved

The cache reset, the husky revalidation, the Airtable sync and the `member-created` analytics event SHALL start only after the sign-up is committed, once each per new member. The answer SHALL NOT wait for them. This also applies to the legacy `POST /v1/participants-request` with participant type `MEMBER`.

#### Scenario: A follow-up step is slow

- **GIVEN** the cache reset takes longer than the database transaction limit
- **WHEN** a person signs up
- **THEN** the answer is 201 and the member is saved

#### Scenario: Saving the member fails

- **WHEN** the transaction of a sign-up fails
- **THEN** no member is saved and no follow-up step starts

### Requirement: A failed follow-up step is logged

A follow-up step that fails, or that still runs after 10 seconds, SHALL be logged with the step and the member uid. The log line SHALL NOT hold the name, the email or the text of the error. A failed step SHALL NOT stop the other steps.

#### Scenario: The cache cannot be reached

- **GIVEN** the cache refuses connections
- **WHEN** a person signs up
- **THEN** the answer is 201, one log line names the cache reset, and the other three steps run
