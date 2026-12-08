## MODIFIED Requirements

### Requirement: TV-5. Who gets F1

F1 SHALL go only to the current team leads (a `teamLead` role with no end date or a future one; a member who is not deleted, not access level `Rejected` and not approval `REJECTED`) of each non-`INACTIVE` team with 4 or more viewers (`F1_MIN_VIEWERS`) of whom at least 1 is signed in (`F1_MIN_SIGNED_IN_VIEWERS`); visitors who were not signed in count toward the 4 only up to 2 (`F1_MAX_VISITORS_TOWARD_MIN`), because a new cookie id is a new visitor and is cheap to fake (LAB-3556), so today a team needs at least 2 signed-in viewers. The email, the page and the run report still show the true counts. A team with only visitors, or with fewer than 4 viewers after the cap, SHALL get status `too-few-viewers`. F1 SHALL go through `ActivationEmailService.send` with kind `team-viewers`, `profilePrompt: false` and the team's uid. A recent update of the lead's profile or of the team profile SHALL NOT skip F1. The came-back check and the opt-out still apply. F1 SHALL also wait for the 7-day gap after any activation email to the lead (LAB-3566): a lead who got J3, M1 or F1 on today's UTC date or the 6 UTC dates before it SHALL be skipped with reason `cap`. The same team SHALL get F1 again only after 14 days (`F1_REPEAT_DAYS`). A send about another team SHALL NOT block F1. When `ACTIVATION_F1_TEAM_UIDS` is set, only those teams SHALL be considered. When `ACTIVATION_F1_INACTIVE_DAYS` is a positive number N, only leads not seen in the last N days SHALL be picked and the send SHALL skip a lead seen since; when it is unset, every lead SHALL be picked and no came-back check SHALL apply. It SHALL NOT be set until `lastSeenAt` has been collected for at least N days. A lead SHALL get at most one F1 per run, about their team with the most viewers, visitors who were not signed in counted only up to 2 as in the guard (ties by team name). When that team was already emailed in the last 14 days, the next team SHALL be tried. When the send itself is skipped, no other team SHALL be tried.

#### Scenario: Three viewers

- **GIVEN** Acme has 3 viewers in the last 60 days
- **WHEN** F1 runs
- **THEN** no Acme lead gets F1

#### Scenario: Visitors complete the minimum

- **GIVEN** Acme has 2 signed-in viewers and 2 visitors who were not signed in; Beta has 1 signed-in viewer and 40 visitors
- **WHEN** F1 runs
- **THEN** Acme's leads get F1 with 4 viewers, and no Beta lead gets F1 (1 + 2 counted is under 4); the report shows Beta with 41 viewers

#### Scenario: The same team inside 14 days

- **GIVEN** Acme has 4 viewers and a lead of Acme got F1 about Acme 10 days ago
- **WHEN** F1 runs
- **THEN** that lead does not get F1 about Acme

#### Scenario: Another team inside 14 days

- **GIVEN** a member leads Acme (7 viewers) and Beta (5 viewers), and got F1 about Acme 10 days ago
- **WHEN** F1 runs
- **THEN** the member gets F1 about Beta

#### Scenario: Five viewers

- **GIVEN** Acme has 5 viewers and one team lead
- **WHEN** F1 runs with sending on
- **THEN** the lead gets F1 about Acme

#### Scenario: A lead of two qualifying teams

- **GIVEN** a member leads Acme (7 viewers) and Beta (5 viewers)
- **WHEN** F1 runs
- **THEN** the member gets F1 about Acme only

#### Scenario: A team profile updated yesterday

- **GIVEN** Acme has 5 viewers and its lead updated the team profile yesterday
- **WHEN** F1 runs with sending on
- **THEN** the lead gets F1 about Acme

#### Scenario: Not a current lead of an active team

- **GIVEN** Acme and the `INACTIVE` team Old each have 5 viewers; Acme has a non-lead member and a lead whose lead role ended last month
- **WHEN** F1 runs
- **THEN** none of them gets F1, and no lead of Old gets F1

#### Scenario: Only inactive leads

- **GIVEN** `ACTIVATION_F1_INACTIVE_DAYS=30` and Acme's lead used LabOS yesterday
- **WHEN** F1 runs
- **THEN** the lead does not get F1

#### Scenario: M1 two days ago

- **GIVEN** Acme has 5 viewers and its lead got M1 two days ago
- **WHEN** F1 runs with sending on
- **THEN** the lead is skipped with reason `cap`, and no other team of that lead is tried in this run
