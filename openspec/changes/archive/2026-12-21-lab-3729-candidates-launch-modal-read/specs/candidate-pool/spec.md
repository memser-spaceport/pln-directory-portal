## ADDED Requirements

### Requirement: CP-8. The launch modal read

`GET v1/candidate-pool/announcement` (signed-in member, no cache) SHALL return `{ "show": boolean }` for the Candidates launch modal (LAB-3729). `show` SHALL be true only when the viewer is in the launch audience (`CandidatesLaunchAudienceService.includes`, CP-5) and `Member.uiFlags.candidates_announcement` is not true. Everyone else SHALL get `{ "show": false }`, a member who is not found and a Directory Admin outside the launch audience included; the route SHALL NOT answer 403 or 404. A request with no session SHALL get 401 from the guard. The flag is set by the frontend through `PATCH v1/members/:uid/ui-flags` when the member closes the modal; the backend only reads it. The flags SHALL be read first, and the audience SHALL NOT be queried when the flag is already set. The read SHALL NOT change who can open the Candidates page (CP-1).

#### Scenario: In the launch audience, not seen

- **GIVEN** a member in the launch audience whose `uiFlags` is null or has other keys only
- **WHEN** the member reads the route
- **THEN** `show` is true

#### Scenario: Already seen

- **GIVEN** a member in the launch audience whose `uiFlags` has `candidates_announcement: true`
- **WHEN** the member reads the route
- **THEN** `show` is false and the audience is not queried

#### Scenario: Not in the launch audience

- **GIVEN** a member outside the launch audience, a Directory Admin among them, or a session whose member is not found
- **WHEN** the route is read
- **THEN** `show` is false, with status 200
