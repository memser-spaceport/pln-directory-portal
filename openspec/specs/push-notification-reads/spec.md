# push-notification-reads Specification

## Purpose

How notifications in the app are marked as read in one request (LAB-3834). The other routes are in `docs/PUSH_NOTIFICATIONS.md`.

## Requirements

### Requirement: PNR-1. Mark a list of notifications as read

`POST /v1/push-notifications/read` SHALL mark the notifications in `uids` as read for the signed-in member, 1 to 200 in one request. Any other body SHALL be 400 and SHALL store nothing. Without a session the response SHALL be 401.

Only notifications of the member SHALL be marked: those sent to them, public ones, and those for a permission that they hold. Unknown ids and ids of other people SHALL be left out of the answer, without an error. The answer SHALL be `{ uids }`: the sent ids of the member that are read now, also those that were read before, each once.

#### Scenario: A member comes back after a long time

- **GIVEN** a member with 45 unread notifications that link to Home
- **WHEN** the page sends their ids in one request
- **THEN** all 45 are read and the answer has the 45 ids
- **AND** the other tabs get one message

#### Scenario: An id of another person

- **WHEN** the list has a notification that was sent to someone else
- **THEN** the response is 200 without that id, and the notification stays unread

### Requirement: PNR-2. One write and one message

A request SHALL be stored whole or not at all, and SHALL take one write per kind of notification, not one per id. The member's tabs SHALL get one `notification:update` with `{ ids, status: 'read' }` after the commit, for the ids that were unread before, and none when nothing changed. `PATCH /v1/push-notifications/:uid/read` SHALL stay for one notification.

#### Scenario: The same list twice

- **WHEN** two tabs send the same list
- **THEN** both get the same ids, and the second request writes nothing
