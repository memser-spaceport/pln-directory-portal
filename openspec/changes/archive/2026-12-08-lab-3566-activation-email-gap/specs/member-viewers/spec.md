## MODIFIED Requirements

### Requirement: MV-4. Who gets M1

M1 SHALL go, through `ActivationEmailService.send` with kind `member-viewers`, `profilePrompt: true`, no team and `notSeenSince: null`, to an approved member (LAB-3565): a member who is not deleted, not `Rejected` (access level) or `REJECTED` (approval), does not have the `job_aspirant` policy, has a `memberApproval` in state `APPROVED` or `VERIFIED` (`M1_APPROVED_STATES`; a `PENDING` member or a member with no approval row SHALL get status `not-approved`), and has at least 3 viewers (`M1_MIN_VIEWERS`) of whom at least 1 is signed in (`M1_MIN_SIGNED_IN_VIEWERS`); visitors who were not signed in count toward the 3 only up to 2 (`M1_MAX_VISITORS_TOWARD_MIN`), because a new cookie id is a new visitor and is cheap to fake (LAB-3555). The email, the page and the report still show the true counts. A member with only visitors, or 1 member and 1 visitor, SHALL get status `too-few-viewers`. The shared send rules apply: no M1 within 7 UTC dates of any activation email and within 30 UTC dates of the last M1 (LAB-3566), the opt-out, and the 90-day pause after the member's own profile update; recent LabOS activity SHALL NOT exclude a member (a member who came back to LabOS, even today, SHALL still get it). While `MEMBER_VIEWERS_PAGE_ENABLED` is not `true` M1 SHALL send nothing (status `page-off`), because its primary button opens the viewers page. A member SHALL get at most one M1 per run.

#### Scenario: Three viewers

- **GIVEN** Alex's profile has 5 viewers and Alex got no activation email in the last 7 UTC dates and no M1 in the last 30
- **WHEN** M1 runs
- **THEN** Alex gets M1

#### Scenario: Two viewers

- **GIVEN** a profile with 2 viewers
- **WHEN** M1 runs
- **THEN** no email is sent

#### Scenario: Job Aspirant

- **GIVEN** a Job Aspirant whose profile has 5 viewers
- **WHEN** M1 runs
- **THEN** no email is sent (`job-aspirant`)

#### Scenario: Pending or no approval

- **GIVEN** a member whose profile has 5 viewers and whose approval is `PENDING`, or who has no approval row
- **WHEN** M1 runs
- **THEN** no email is sent (`not-approved`)

#### Scenario: Verified member

- **GIVEN** a member whose approval is `VERIFIED` and whose profile has 5 viewers
- **WHEN** M1 runs
- **THEN** the member gets M1

#### Scenario: Active in LabOS today

- **GIVEN** an approved member with 5 viewers who was last seen in LabOS today
- **WHEN** M1 runs
- **THEN** the member gets M1

#### Scenario: Opted out

- **GIVEN** an approved member with 5 viewers who turned activation emails off
- **WHEN** M1 runs
- **THEN** the member is skipped with reason `opted-out`

#### Scenario: Recent profile update

- **GIVEN** Alex updated their own profile 20 days ago
- **WHEN** M1 runs
- **THEN** Alex is skipped with reason `profile-updated`

#### Scenario: F1 two days ago

- **GIVEN** an approved member with 5 viewers who got F1 two days ago
- **WHEN** M1 runs
- **THEN** the member is skipped with reason `cap`, and can get M1 on the next weekly run
