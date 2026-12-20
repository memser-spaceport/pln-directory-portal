## MODIFIED Requirements

### Requirement: One email and one notification per request

For each accepted request the system SHALL store one `TimeRequest` row (requester, target, message, creation time), send one email to the target member through SES, and create one in-app push notification for the target member only. The email From header SHALL be `"Protocol Labs - Member Services" <SES_SOURCE_EMAIL>` when `SES_SOURCE_EMAIL` is set. The email subject SHALL be "{requester name} would like time with you", its Reply-To SHALL be the requester's email, and its body SHALL show a card with the requester (initials, name, role and main team) quoting the HTML-escaped message with a link to the requester's profile, a "Reply to {first name}" button that opens a reply to the requester's email, a link to the target's own profile to set up office hours, and a link that opens LabOS contact support. The notification SHALL have category `OFFICE_HOURS_REQUEST`, the same title, the message as description and the link `/members/{requesterUid}`. The system SHALL NOT create an intro request, a follow-up or booking record, and SHALL NOT change `scheduleMeetingCount`.

#### Scenario: Request sent

- **WHEN** a member's time request is accepted
- **THEN** one `TimeRequest` row is stored
- **AND** one email goes to the target member with Reply-To set to the requester's email
- **AND** one `OFFICE_HOURS_REQUEST` notification goes to the target member only

#### Scenario: Message with HTML

- **WHEN** the message contains `<b>hi</b>`
- **THEN** the email shows it as text, escaped
