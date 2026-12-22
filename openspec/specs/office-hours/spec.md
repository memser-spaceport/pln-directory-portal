# office-hours Specification

## Purpose
The office-hours module records meeting interactions and checks each member's office-hours booking link, storing the result as the member's office-hours status.

## Requirements

### Requirement: Link check status

The link check SHALL return `NOT_FOUND` for an empty link, `OK` when the link answers with a status from 200 to 399, and `BROKEN` for any other status, a timeout or a network error. A link with no scheme SHALL get `https://`. The member check-link endpoint, the admin batch check, the member link update and the per-member check SHALL all use this check.

#### Scenario: A public link answers 200

- **GIVEN** a member link `https://calendly.com/someone` that resolves to a public address
- **WHEN** the link is checked
- **THEN** the status is `OK`

#### Scenario: A public link answers 404

- **GIVEN** a public link that answers 404
- **WHEN** the link is checked
- **THEN** the status is `BROKEN`

### Requirement: Only public https links are fetched

The link check SHALL send a request only to an https URL on the default port whose host is a name (not an IP literal, not `localhost`) that resolves only to public addresses. The request SHALL connect to the checked address. A link that fails SHALL be `BROKEN` and SHALL get no request. Loopback, private, link-local, CGNAT, unique-local, documentation, benchmarking, multicast and unspecified addresses, and IPv6 forms that carry an IPv4 address, are not public.

#### Scenario: A link to an internal address

- **GIVEN** a link `https://169.254.169.254/latest/meta-data`, `http://calendly.com/x`, `https://calendly.com:8443/x` or `https://localhost/`
- **WHEN** the link is checked
- **THEN** the status is `BROKEN`
- **AND** the server sends no request

#### Scenario: A host name that resolves to a private address

- **GIVEN** a link whose host name resolves to `10.0.0.5`
- **WHEN** the link is checked
- **THEN** the status is `BROKEN`
- **AND** the server sends no request

### Requirement: Each redirect is checked

The link check SHALL follow redirects by hand, at most 5, and SHALL check each redirect target with the same rule before it sends the request. A redirect to a target that fails, or a sixth redirect, SHALL make the status `BROKEN`, and the failing target SHALL get no request.

#### Scenario: A public link redirects to a private address

- **GIVEN** a public link that redirects to `https://169.254.169.254/`
- **WHEN** the link is checked
- **THEN** the status is `BROKEN`
- **AND** the server sends no request to the redirect target

#### Scenario: Too many redirects

- **GIVEN** a public link that redirects more than 5 times
- **WHEN** the link is checked
- **THEN** the status is `BROKEN`

### Requirement: An interaction is saved from its own fields

`POST /v1/members/:uid/interactions` SHALL check the body and SHALL read only `type`, `data`, `targetMemberUid` and `hasFollowUp` from it. `data` SHALL be stored as the JSON value that was sent; a null `data` SHALL leave the column empty. The source member SHALL be the signed-in member. Any other key SHALL be left out of the save without an error. A `type` that is missing or not an interaction type, or another listed field of the wrong type, SHALL answer 400 with a message that names the field, and nothing is saved.

#### Scenario: A page books office hours

- **GIVEN** a signed-in member
- **WHEN** the page sends `{ "data": {}, "hasFollowUp": true, "type": "SCHEDULE_MEETING", "targetMemberUid": "member-2" }`
- **THEN** the interaction is saved with these values and the signed-in member as its source
- **AND** its two follow-ups are created

#### Scenario: A body with other keys

- **WHEN** an interaction body also has `uid`, `createdAt` or an unknown key
- **THEN** the interaction is saved as if those keys were not sent

#### Scenario: A field of the wrong type

- **WHEN** an interaction body has `hasFollowUp` set to `"yes"`
- **THEN** the answer is 400 and the message names `hasFollowUp`
- **AND** nothing is saved

### Requirement: Feedback is saved from its own fields

`POST /v1/members/:uid/follow-ups/:uid/feedbacks` SHALL check the body and SHALL read only `type`, `data`, `rating`, `comments` and `response` from it. The follow-up SHALL come from the path and the creator SHALL be the signed-in member. `rating`, `comments` and `data` MAY be missing or null. Any other key SHALL be left out of the save without an error. A listed field of the wrong type SHALL answer 400 with a message that names the field, and nothing is saved.

#### Scenario: The rating form is sent

- **GIVEN** a follow-up of the signed-in member
- **WHEN** the form sends `type`, `data`, `rating`, `comments` and `response`
- **THEN** the feedback is saved with these values for that follow-up
- **AND** the follow-up becomes `COMPLETED`

#### Scenario: A body with other keys

- **WHEN** a feedback body also has `followUpUid`, `createdBy` or an unknown key
- **THEN** the feedback is saved as if those keys were not sent

### Requirement: The link check body

`POST /v1/office-hours/check-link` SHALL read only `link` from the body. A missing, null or empty `link` SHALL return `NOT_FOUND`. A `link` that is not text SHALL answer 400.

#### Scenario: A link that is not text

- **WHEN** the body is `{ "link": 5 }`
- **THEN** the answer is 400 and no request is sent
