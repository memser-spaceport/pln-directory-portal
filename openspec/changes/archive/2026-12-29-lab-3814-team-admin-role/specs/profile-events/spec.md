## RENAMED Requirements

- FROM: `### Requirement: A team lead or an admin sets who from the team is going to an event`
- TO: `### Requirement: A team lead, a team admin or a directory admin sets who from the team is going to an event`

## MODIFIED Requirements

### Requirement: A team lead, a team admin or a directory admin sets who from the team is going to an event

The system SHALL serve `GET /v1/teams/:uid/events/:eventUid/attendance` and `PUT /v1/teams/:uid/events/:eventUid/attendance` (LAB-3488) with a user token, without caching. Only a team lead, a team admin (`team-roles`) or a directory admin MAY use them; anyone else SHALL get 403, a request without a token 401, and an unknown team or event 404. A current team member has a role on the team with no end date or one in the future and is not deleted.

`GET` SHALL return `{ members, memberUids, lockedUids }`: `members` is the current team members `{ uid, name, imageUrl }` sorted by name (`imageUrl` null without an image); `memberUids` the current members with a guest row for the event, whatever their `showOnProfile`; `lockedUids` those of them whose row for the event has a host, speaker or sponsor role or an `associationUid`.

`PUT` SHALL take `{ memberUids }` (unique, at most 200, may be empty) as the full set of team members going, and return `{ memberUids, added, removed }`. The membership and attendance reads, the diff and the writes SHALL run in one transaction that locks the event row. After the commit it SHALL notify the added members, then subscribe them to the gathering, refresh the event's IRL gathering push candidates (and the gathering's pushes when someone was removed), reset the guest cache and stamp the team's profile activity (`TeamActivity.profileUpdatedAt`, as an IRL guest add with a team does). A failure in any of these SHALL be logged and SHALL NOT fail the save.

#### Scenario: A lead marks two teammates as going

- **GIVEN** a lead of team T and an upcoming visible event E at a gathering, with no T member going
- **WHEN** the lead sends `PUT` with two current members of T
- **THEN** each gets a guest row for E with the gathering's location, `teamUid` T and no host, speaker or sponsor role
- **AND** each added member other than the lead gets an `EVENT` notification "<lead> added you to <E>", "Going with <T>.", linking to `/events?event=<E uid>`
- **AND** each is subscribed to the gathering, E's push candidates are refreshed and T's profile activity is stamped

#### Scenario: Unchecking a member removes only that event

- **GIVEN** a T member going to E and to another event F
- **WHEN** the lead sends `PUT` for E without that member
- **THEN** the member's rows for E are deleted and the row for F stays
- **AND** rows of people who are not current T members are never touched

#### Scenario: A host cannot be removed here

- **GIVEN** a T member whose row for E is a host row, or comes from an event association
- **WHEN** `GET` is requested, **THEN** the member is in `lockedUids`
- **WHEN** the lead sends `PUT` without that member, **THEN** the response is 400 and nothing is written

#### Scenario: A follow-up fails after the save

- **WHEN** a notification, the gathering subscription, a push refresh, the cache reset or the activity stamp fails
- **THEN** the failure is logged, the remaining steps still run and the save answers 200

#### Scenario: Invalid saves

- **WHEN** `PUT` names someone who is not a current member of T, or E has ended, is not approved or deleted, or has no gathering
- **THEN** the response is 400 and nothing is written

#### Scenario: A lead of another team

- **GIVEN** a lead or a team admin of team U who has no such role on T and is not a directory admin
- **WHEN** they request or save T's attendance for E
- **THEN** the response is 403
