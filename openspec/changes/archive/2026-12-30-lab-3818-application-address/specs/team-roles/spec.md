## MODIFIED Requirements

### Requirement: TR-5. Where applications are sent

`jobReferEmail` and `jobReferCcEmails` receive the applications to the team's roles, so only a Team Lead or a Directory Admin SHALL change them. A Team Admin's save that has another value SHALL be 403 with `Only a team lead or a directory admin can change where job applications go`, and nothing SHALL be stored. A save that sends the stored value back, or leaves the fields out, SHALL pass. Null, an empty string and a missing value are the same value; letter case, outer spaces and the order of the list do not matter.

The two fields SHALL be in a response only for a signed-in member, the back office or a route behind the internal token (`/v1/internals`). For a signed-out visitor they SHALL be left out wherever a team is in a response, also in one from the cache; an empty value MAY stay. The key SHALL be left out and not set to null, so that a page read signed out does not clear the address when it sends the team back. The job board's `jobReferEmail` SHALL be null for a signed-out visitor, because its contract needs the key, and `inAppApplyAvailable` SHALL NOT change. A list SHALL NOT be filtered, ordered or made distinct by the two fields.

#### Scenario: A signed-out visitor reads a team

- **GIVEN** a team with a `jobReferEmail`
- **WHEN** `GET /v1/teams/<uid>` is called without a user token
- **THEN** the response has the team and no `jobReferEmail`
- **AND** a signed-in member gets it

#### Scenario: An internal service reads a team

- **WHEN** `GET /v1/internals/teams/<uid>` is called with the internal token
- **THEN** the response has `jobReferEmail` and `jobReferCcEmails`
- **AND** the same token on a public route changes nothing there

#### Scenario: A Team Admin sends the form back

- **GIVEN** a team with a `jobReferEmail`
- **WHEN** a Team Admin saves the whole form with that address unchanged and a new description
- **THEN** the description is stored and the address stays

#### Scenario: A Team Admin changes the address

- **WHEN** a Team Admin saves another `jobReferEmail`
- **THEN** the response is 403 and nothing is stored
