## ADDED Requirements

### Requirement: Member-services display name

The From header of a suggested-candidates email SHALL be `"Protocol Labs - Member Services" <mailbox>`. The mailbox SHALL be `SES_SOURCE_EMAIL` when that variable is set, and `no-reply@plnetwork.io` when it is not.

#### Scenario: SES source is set

- **GIVEN** `SES_SOURCE_EMAIL` is `directory@example.com`
- **WHEN** a suggested-candidates email is sent
- **THEN** the From header is `"Protocol Labs - Member Services" <directory@example.com>`
