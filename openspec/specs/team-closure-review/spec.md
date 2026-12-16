# team-closure-review Specification

## Purpose

Finds teams that may have ceased operations from their linked Affinity company data, and gives directory admins a review queue to confirm or dismiss each closure before any team status changes.

## Requirements

### Requirement: Teams with Affinity closure signals are flagged

The system SHALL flag a team as a closure candidate when the team is active and its linked Affinity company shows a closure signal. A closure signal is a configured closure keyword in the company's deal status or tags (case-insensitive). An exit date alone SHALL NOT flag a team. A team with no linked Affinity company SHALL NOT be flagged.

#### Scenario: A team whose Affinity deal status says it shut down

- **GIVEN** an active team linked to an Affinity company whose deal status is `Dead - Shut down`
- **WHEN** the closure review runs
- **THEN** the team has an open closure candidate

#### Scenario: A team whose Affinity deal status is Portfolio - Inactive

- **GIVEN** an active team linked to an Affinity company whose deal status is `Portfolio - Inactive`
- **WHEN** the closure review runs
- **THEN** the team has an open closure candidate

#### Scenario: An acquired team with only an exit date

- **GIVEN** an active team linked to an Affinity company whose deal status is `Portfolio - Acq.` and that has an exit date
- **WHEN** the closure review runs
- **THEN** the team has no closure candidate

#### Scenario: A team with no Affinity link

- **GIVEN** an active team with no linked Affinity company
- **WHEN** the closure review runs
- **THEN** the team has no closure candidate

#### Scenario: An already inactive team

- **GIVEN** a team with status `INACTIVE` whose Affinity company shows a closure signal
- **WHEN** the closure review runs
- **THEN** no new closure candidate is created for it

### Requirement: Each candidate keeps the Affinity evidence used to flag it

The system SHALL store, with each closure candidate, the Affinity evidence that triggered it: which signals matched, the deal status, tags and exit date it read, the company's last contact date, and when Affinity data was last pulled. The evidence SHALL be returned with the candidate.

#### Scenario: An admin reads the evidence

- **GIVEN** a team flagged because its Affinity tags contain `defunct`
- **WHEN** a directory admin lists closure candidates
- **THEN** the candidate shows the matched keyword `defunct`, the tags it was found in, and the Affinity pull time

### Requirement: A flag does not change team status

The system SHALL NOT change a team's status, access level or visibility when it flags the team. The team SHALL stay in lists, search and its page as before until an admin confirms the closure.

#### Scenario: A flagged team stays active

- **GIVEN** an active team with an open closure candidate
- **WHEN** a signed-in member searches for its name
- **THEN** the team is in the results
- **AND** the team's status is `ACTIVE`

### Requirement: The closure review runs on a schedule

The system SHALL run the closure review on a configurable schedule, weekly by default, only when the review job is enabled in that environment. A run SHALL add candidates for teams newly matching a signal since the last run. Only one run SHALL execute at a time across API instances.

#### Scenario: A new signal is picked up by the next run

- **GIVEN** the job is enabled and a team's Affinity company gets a closure keyword after the last run
- **WHEN** the next scheduled run executes
- **THEN** the team has an open closure candidate

#### Scenario: The job is disabled

- **GIVEN** the review job is not enabled in the environment
- **WHEN** the schedule fires
- **THEN** no candidates are created

### Requirement: Admins list closure candidates

The system SHALL let a directory admin list closure candidates with their team (uid, name, logo, status) and evidence, filtered by state (open by default, confirmed, or dismissed), searchable by part of the team name, sortable by detection time (newest first, the default) or by score (highest first, candidates without a score last), and paginated. A caller who is not a directory admin SHALL be refused.

#### Scenario: An admin lists open candidates

- **GIVEN** two open candidates and one dismissed candidate
- **WHEN** a directory admin lists closure candidates without a state filter
- **THEN** the two open candidates are returned with their evidence

#### Scenario: A member is refused

- **WHEN** a signed-in member who is not a directory admin lists closure candidates
- **THEN** the request is refused with 401 or 403

### Requirement: Confirming a closure marks the team INACTIVE

The system SHALL, when a directory admin confirms an open candidate, set the team's status to `INACTIVE`, keep its access level, reset the teams cache, and record the candidate as confirmed with the admin and time. A confirmed team SHALL then be hidden as a deleted team is.

#### Scenario: An admin confirms a closure

- **GIVEN** an active team with an open closure candidate
- **WHEN** a directory admin confirms the closure
- **THEN** the team's status is `INACTIVE`
- **AND** the candidate is confirmed, with the admin and time recorded

#### Scenario: Confirming a candidate that is not open

- **GIVEN** a candidate that is already dismissed
- **WHEN** a directory admin confirms it
- **THEN** the request is refused with 409 and the team's status does not change

### Requirement: Dismissing a candidate keeps the team active

The system SHALL, when a directory admin dismisses an open candidate, leave the team unchanged and record the candidate as dismissed with the admin, time and an optional note. The review SHALL NOT flag that team again unless its matched Affinity evidence changes.

#### Scenario: An admin dismisses a false positive

- **GIVEN** an active team with an open closure candidate
- **WHEN** a directory admin dismisses it with the note `Rebranded, still operating`
- **THEN** the team's status is `ACTIVE`
- **AND** the candidate is dismissed with the note

#### Scenario: The same evidence does not flag the team again

- **GIVEN** a dismissed candidate and unchanged Affinity evidence for its team
- **WHEN** the closure review runs
- **THEN** no new open candidate is created for the team

#### Scenario: New evidence flags the team again

- **GIVEN** a dismissed candidate whose team's Affinity deal status later changes to a different closure keyword
- **WHEN** the closure review runs
- **THEN** the team has a new open closure candidate

### Requirement: Admins review candidates in back-office

The back-office SHALL show a closure review page that lists open candidates with their team and Affinity evidence, newest first and 20 per page, with a team name search and a sort by highest score. Page controls SHALL reach every candidate. It lets a directory admin confirm a closure or dismiss a candidate with an optional note. A confirmed or dismissed candidate SHALL leave the open list.

#### Scenario: An admin confirms from back-office

- **GIVEN** an admin on the back-office closure review page with one open candidate
- **WHEN** the admin clicks Confirm closure and accepts the prompt
- **THEN** the candidate leaves the open list
- **AND** the team shows as Inactive on the back-office teams page

#### Scenario: The queue is longer than one page

- **GIVEN** 178 open candidates
- **WHEN** an admin opens the Open tab and goes to page 9
- **THEN** the page shows the 18 oldest open candidates

#### Scenario: The last candidate on the last page is reviewed

- **GIVEN** 21 open candidates and an admin on page 2
- **WHEN** the admin confirms the only candidate on that page
- **THEN** the list shows page 1
