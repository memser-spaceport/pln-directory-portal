# team-closure-review Specification

## Purpose

Finds teams that may have ceased operations from their linked Affinity company data, and gives directory admins a review queue to confirm or dismiss each closure before any team status changes.

## Requirements

### Requirement: Teams with Affinity closure signals are flagged

The system SHALL flag a team as a closure candidate when the team is active and its linked Affinity company shows a closure signal. A closure signal is a configured closure keyword in the company's deal status or tags (case-insensitive). An exit date alone SHALL NOT flag a team. A team with no linked Affinity company SHALL NOT be flagged from Affinity; the activity scorecard covers it. A candidate from Affinity SHALL have source `AFFINITY`.

#### Scenario: A team whose Affinity deal status says it shut down

- **GIVEN** an active team linked to an Affinity company whose deal status is `Dead - Shut down`
- **WHEN** the closure review runs
- **THEN** the team has a closure candidate with source `AFFINITY`

#### Scenario: A team whose Affinity deal status is Portfolio - Inactive

- **GIVEN** an active team linked to an Affinity company whose deal status is `Portfolio - Inactive`
- **WHEN** the closure review runs
- **THEN** the team has a closure candidate with source `AFFINITY`

#### Scenario: An acquired team with only an exit date

- **GIVEN** an active team linked to an Affinity company whose deal status is `Portfolio - Acq.` and that has an exit date
- **WHEN** the closure review runs
- **THEN** the team has no closure candidate

#### Scenario: A team with no Affinity link

- **GIVEN** an active team with no linked Affinity company
- **WHEN** the closure review runs
- **THEN** the team has no closure candidate with source `AFFINITY`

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

The system SHALL NOT change a team's status, access level or visibility when it flags the team for admin review. The team SHALL stay in lists, search and its page as before until an admin confirms the closure. The only status changes without an admin are the auto-confirm rules, and they apply only while auto-confirm is enabled.

#### Scenario: A flagged team stays active

- **GIVEN** an active team with an open closure candidate
- **WHEN** a signed-in member searches for its name
- **THEN** the team is in the results
- **AND** the team's status is `ACTIVE`

#### Scenario: Auto-confirm disabled

- **GIVEN** auto-confirm is not enabled in the environment
- **AND** an active team whose Affinity deal status is `Portfolio - Inactive`
- **WHEN** the closure review runs
- **THEN** the team has an open closure candidate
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

The system SHALL let a directory admin list closure candidates. Each candidate has its team (uid, name, logo, status), evidence, source, score (when it came from the scorecard) and whether it was auto-confirmed. The list SHALL be filterable by state (open by default, confirmed, dismissed, reactivated) and by source, searchable by part of the team name, sortable by detection time (newest first, the default), by score (highest first, candidates without a score last), or by team priority (priority 1 first, then score, then newest), and paginated. A caller who is not a directory admin SHALL be refused.

#### Scenario: An admin lists open candidates

- **GIVEN** two open candidates and one dismissed candidate
- **WHEN** a directory admin lists closure candidates without a state filter
- **THEN** the two open candidates are returned with their evidence

#### Scenario: An admin filters by source

- **GIVEN** one open candidate with source `AFFINITY` and one with source `ACTIVITY_SCORECARD` and score 80
- **WHEN** a directory admin lists open candidates with source `ACTIVITY_SCORECARD`
- **THEN** only the scorecard candidate is returned, with its score 80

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

The back-office SHALL show a closure review page. It lists candidates with their team, source, score and evidence, filtered by state and source, newest first and 20 per page, with a team name search and a sort by highest score. Page controls SHALL reach every candidate. A directory admin can confirm a closure, dismiss a candidate with an optional note, or reactivate a confirmed team. A confirmed or dismissed candidate SHALL leave the open list. An auto-confirmed candidate SHALL be marked as automatic.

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

#### Scenario: An admin sees an auto-close

- **GIVEN** a team closed automatically from its Affinity deal status
- **WHEN** an admin opens the Confirmed tab
- **THEN** the candidate is shown with an automatic badge and its evidence

### Requirement: An Affinity deal-status match closes the team without approval

While auto-confirm is enabled, the system SHALL set a team `INACTIVE` without admin approval when its linked Affinity company's deal status matches a closure keyword. It SHALL record the candidate as confirmed and auto-confirmed, keep the access level, and reset the teams cache. The candidate SHALL NOT enter the admin queue. A match only in tags SHALL go to admin review.

#### Scenario: Affinity marks a team inactive

- **GIVEN** auto-confirm is enabled
- **AND** an active team whose Affinity deal status is `Portfolio - Inactive`
- **WHEN** the closure review runs
- **THEN** the team's status is `INACTIVE`
- **AND** its candidate is confirmed and auto-confirmed
- **AND** the team is not in the open list

#### Scenario: A tag-only match

- **GIVEN** auto-confirm is enabled
- **AND** an active team whose Affinity deal status has no closure keyword but whose tags contain `defunct`
- **WHEN** the closure review runs
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: Existing open Affinity candidates

- **GIVEN** an open candidate created from the deal status `Portfolio - Inactive` before auto-confirm was enabled
- **WHEN** auto-confirm is enabled and the closure review runs
- **THEN** the candidate is confirmed and auto-confirmed and the team is `INACTIVE`

### Requirement: A very high score with strong evidence closes the team without approval

While auto-confirm is enabled, the system SHALL set a team `INACTIVE` without admin approval when its activity score is above the auto-confirm threshold (95 by default, strictly above), the score has at least one strong evidence item with a source URL, and the team's priority is not 1, 2 or 3. It SHALL record a confirmed, auto-confirmed candidate with source `ACTIVITY_SCORECARD` and the score.

#### Scenario: A 96% score with an official shutdown post

- **GIVEN** auto-confirm is enabled
- **AND** a team not marked inactive in Affinity, scored 96 with a strong evidence item linking the team's shutdown announcement
- **WHEN** the score is routed
- **THEN** the team's status is `INACTIVE`
- **AND** the candidate is auto-confirmed with score 96

#### Scenario: Exactly the threshold

- **GIVEN** a team scored exactly 95 with strong evidence
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: A high score with only weak evidence

- **GIVEN** a team scored 97 whose evidence is only an unreachable website and a dormant LinkedIn page
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

### Requirement: A medium score goes to admin review

The system SHALL open a closure candidate with source `ACTIVITY_SCORECARD`, the score and the AI evidence in two cases. The first is a score from the review threshold (50 by default) up to the auto-confirm threshold. The second is a score above the auto-confirm threshold that the auto rule does not close. The team SHALL keep its status until an admin decides. A score below the review threshold SHALL NOT create a candidate.

#### Scenario: A 94% score

- **GIVEN** a team not marked inactive in Affinity, scored 94
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate with score 94
- **AND** the team's status is unchanged until an admin confirms

#### Scenario: A low score

- **GIVEN** a team scored 20
- **WHEN** the score is routed
- **THEN** the team has no closure candidate

#### Scenario: A team already flagged by Affinity

- **GIVEN** a team with an open candidate with source `AFFINITY`
- **WHEN** its activity score is routed
- **THEN** no second open candidate is created for the team

### Requirement: Stale open candidates are closed by the system

The system SHALL dismiss an open candidate, recording the system as reviewer and a note naming the reason, when its evidence is gone on a later run. For an Affinity candidate, that means the company no longer matches a closure keyword. For a scorecard candidate, it means the team's new score is below the review threshold. The team SHALL NOT be changed.

#### Scenario: The Affinity status changes back

- **GIVEN** an open Affinity candidate for a team whose deal status changed from `Portfolio - Inactive` to `Portfolio`
- **WHEN** the closure review runs
- **THEN** the candidate is dismissed by the system with a note that the evidence is gone

### Requirement: Admins can reactivate a confirmed team

The system SHALL let a directory admin reactivate a confirmed candidate, manual or automatic. Reactivating sets the team back to `ACTIVE`, keeps its access level, resets the teams cache, and records the admin and time. A reactivated team SHALL NOT be closed or flagged again on the same evidence. Reactivating a candidate that is not confirmed SHALL be refused with 409.

#### Scenario: Undo an auto-close

- **GIVEN** a team closed automatically from its Affinity deal status
- **WHEN** a directory admin reactivates the candidate
- **THEN** the team's status is `ACTIVE`
- **AND** the next closure review does not close it again while the Affinity evidence is unchanged

#### Scenario: Reactivating an open candidate

- **GIVEN** an open candidate
- **WHEN** a directory admin reactivates it
- **THEN** the request is refused with 409

### Requirement: A dismissed scorecard candidate is not reopened on reworded evidence

The system SHALL NOT open a new scorecard candidate for a team whose latest scorecard candidate was dismissed or reactivated by an admin within the cooldown (90 days by default), unless the new score has a strong evidence URL the reviewed candidate did not have.

#### Scenario: Same evidence within the cooldown

- **GIVEN** a scorecard candidate an admin dismissed 30 days ago
- **WHEN** the team is scored 70 again with no new strong evidence URL
- **THEN** no new open candidate is created

#### Scenario: New strong evidence within the cooldown

- **GIVEN** a scorecard candidate an admin dismissed 30 days ago
- **WHEN** the team is scored 90 with a new official shutdown announcement URL
- **THEN** the team has a new open closure candidate

### Requirement: Admins read outcome counts

The system SHALL let a directory admin read counts of closure candidates by source and decision path: open, admin-confirmed, auto-confirmed, dismissed by an admin, dismissed by the system, and reactivated. The counts SHALL NOT include team or member details.

#### Scenario: Counts after a run

- **GIVEN** one auto-confirmed Affinity candidate and two open scorecard candidates
- **WHEN** a directory admin reads the outcome counts
- **THEN** the response shows `AFFINITY` auto-confirmed 1 and `ACTIVITY_SCORECARD` open 2
- **AND** it contains no team names or uids
