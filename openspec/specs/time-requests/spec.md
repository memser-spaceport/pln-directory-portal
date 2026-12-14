# time-requests Specification

## Purpose

The time-requests module lets a signed-in member ask a member who has no office-hours link for time ("Request time", LAB-3400). It stores the request, emails the target member once and sends them one in-app notification. It is not an intro request and not a booking.

## Requirements

### Requirement: Accept a time request

The system SHALL accept `POST /v1/time-requests` from a signed-in member (the `UserTokenValidation` guard; the requester is the member with the session email). The body has `targetMemberUid` and `message`. `message` is required, trimmed, and 1 to 1000 characters. A body that fails these rules SHALL get HTTP 400. The response is HTTP 201 `{ uid }`. Repeat requests to the same member SHALL be accepted, each as a new request.

#### Scenario: An eligible member requests time

- **GIVEN** a signed-in member with `oh.demand.write`
- **AND** an active target member with no office-hours link
- **WHEN** the member posts the target uid and a message
- **THEN** the response is HTTP 201 `{ uid }`

#### Scenario: Message too long

- **WHEN** a member posts a message of 1001 characters, or one that is blank after trimming
- **THEN** the response is HTTP 400
- **AND** nothing is stored or sent

### Requirement: Refuse requests that do not apply

The system SHALL answer HTTP 400 when the target is the requester, HTTP 403 when the requester lacks the access-control-v2 permission `oh.demand.write`, HTTP 404 when the target member does not exist, is deleted, or has access level `L0` or `Rejected`, and HTTP 409 when the target member has an office-hours link. A refused request SHALL NOT be stored, emailed or notified.

#### Scenario: Request time with yourself

- **WHEN** a member posts their own uid as `targetMemberUid`
- **THEN** the response is HTTP 400

#### Scenario: Requester without permission

- **GIVEN** a signed-in member without `oh.demand.write`
- **WHEN** the member posts a time request
- **THEN** the response is HTTP 403

#### Scenario: Deleted target

- **WHEN** a member posts the uid of a deleted member
- **THEN** the response is HTTP 404

#### Scenario: Target has office hours

- **GIVEN** a target member with an office-hours link
- **WHEN** a member posts a time request to them
- **THEN** the response is HTTP 409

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

### Requirement: Delivery failures do not fail the request

A failed email or notification SHALL be logged and SHALL NOT change the response, as with the intro request's Telegram post. The stored request is kept.

#### Scenario: SES fails

- **GIVEN** SES rejects the email
- **WHEN** a member's time request is accepted
- **THEN** the response is HTTP 201 `{ uid }`
- **AND** the notification is still sent
- **AND** the error is logged
