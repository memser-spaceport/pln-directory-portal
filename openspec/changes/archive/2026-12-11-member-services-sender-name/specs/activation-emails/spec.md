## ADDED Requirements

### Requirement: Activation emails use the member-services display name

The From header of an activation email SHALL be `"Protocol Labs - Member Services" <mailbox>`. The display name SHALL match the digest sender name. The mailbox SHALL be `SES_SOURCE_EMAIL` when that variable is set, and `no-reply@plnetwork.io` when it is not. The display name SHALL NOT come from an environment variable.

#### Scenario: SES source is set

- **GIVEN** `SES_SOURCE_EMAIL` is `labos@example.com`
- **WHEN** an activation email is sent
- **THEN** the From header is `"Protocol Labs - Member Services" <labos@example.com>`
