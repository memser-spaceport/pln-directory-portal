## ADDED Requirements

### Requirement: CP-8. The launch modal read

`GET v1/candidate-pool/announcement` (signed-in member, no cache) SHALL return `{ "show": boolean }` for the Candidates launch modal (LAB-3729). `show` SHALL be true only while the setting `CANDIDATES_LAUNCH_MODAL_ENABLED` is `true` (after trim and lower case, read on each request; anything else, unset included, is off), the viewer is in the launch audience (`CandidatesLaunchAudienceService.includes`, CP-5) and `Member.uiFlags.candidates_announcement` is not true. Everyone else SHALL get `{ "show": false }`, a member who is not found and a Directory Admin outside the launch audience included; the route SHALL NOT answer 403 or 404. A request with no session SHALL get 401 from the guard. The flag is set by the frontend through `PATCH v1/members/:uid/ui-flags` when the member closes the modal; the backend only reads it. While the setting is off the route SHALL answer `{ "show": false }` before any database read, and still needs a session (401 without one). The flags SHALL be read first, and the audience SHALL NOT be queried when the flag is already set. The read SHALL NOT change who can open the Candidates page (CP-1). Nothing else SHALL read the setting: not the launch email run (CP-7), not `includes()`, not access to the page.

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

#### Scenario: The switch is off

- **GIVEN** `CANDIDATES_LAUNCH_MODAL_ENABLED` is unset, empty, `false` or `1`, and a member in the launch audience has not seen the modal
- **WHEN** the member reads the route
- **THEN** `show` is false, with status 200, and no database read is made; with the value `true`, `true` with spaces around it or `True` the route answers as in the other scenarios
