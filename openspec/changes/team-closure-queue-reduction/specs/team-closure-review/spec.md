# Spec Delta

## ADDED Requirements

### Requirement: A dead website with no alive signal closes a low-priority team without approval

While the dead-website rule is enabled (off by default, separate from auto-confirm), the system SHALL set a team `INACTIVE` without admin approval when all hold: score at or above the rule's minimum (80 by default), website failed 2 or more checks in a row, no alive signal of any kind in 365 days, and priority 4, 5 or 99. It SHALL record a confirmed, auto-confirmed scorecard candidate and reset the teams cache.

#### Scenario: A low-priority team with a dead website

- **GIVEN** the dead-website rule is enabled
- **AND** a priority 5 team with score 85, a website that failed 3 checks in a row and no alive signal in 365 days
- **WHEN** the score is routed
- **THEN** the team's status is `INACTIVE`
- **AND** its scorecard candidate is confirmed and auto-confirmed with score 85

#### Scenario: The rule is disabled

- **GIVEN** the dead-website rule is disabled and auto-confirm is enabled
- **AND** the same priority 5 team with score 85 and only weak evidence
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: One failed website check

- **GIVEN** the dead-website rule is enabled
- **AND** a priority 5 team with score 85, a website that failed only the latest check, and no alive signal in 365 days
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: A parked domain

- **GIVEN** the dead-website rule is enabled
- **AND** a priority 5 team with score 90 whose website shows a domain-parking page, and no alive signal in 365 days
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: An old alive signal

- **GIVEN** the dead-website rule is enabled
- **AND** a priority 5 team with score 85 and a website that failed 3 checks in a row, whose last news item is 300 days old
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: Below the minimum score

- **GIVEN** the dead-website rule is enabled with the default minimum
- **AND** a priority 5 team with score 79, a website that failed 3 checks in a row and no alive signal in 365 days
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

### Requirement: The dead-website rule never closes important teams, funds or teams an admin kept

The dead-website rule SHALL NOT close a team with priority 1, 2 or 3, a fund, or a team for which an admin has ever dismissed or reactivated a scorecard candidate. Such a team SHALL get an open candidate instead, subject to the dismissal cooldown. When the alive-signal lookup fails, the rule SHALL NOT close the team and SHALL log the error.

#### Scenario: A priority 2 team

- **GIVEN** the dead-website rule is enabled
- **AND** a priority 2 team with score 90, a website that failed 3 checks in a row and no alive signal in 365 days
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: A fund

- **GIVEN** the dead-website rule is enabled
- **AND** a priority 5 fund with score 90, a website that failed 3 checks in a row and no alive signal in 365 days
- **WHEN** the score is routed
- **THEN** the fund has an open closure candidate and stays `ACTIVE`

#### Scenario: An admin reactivated the team before

- **GIVEN** the dead-website rule is enabled
- **AND** a priority 5 team that an admin reactivated 200 days ago, now with score 90, a website that failed 3 checks in a row and no alive signal in 365 days
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: The alive-signal lookup fails

- **GIVEN** the dead-website rule is enabled
- **AND** a team that meets every other condition of the rule
- **WHEN** the alive-signal lookup fails while its score is routed
- **THEN** the team has an open closure candidate and stays `ACTIVE`
- **AND** the error is logged

### Requirement: A dead-website closure records its signals

For each closure by the dead-website rule, the system SHALL store on the confirmed candidate the rule name, score, consecutive website failures, website outcome, team priority and the alive-signal window in days. It SHALL write one log line with the team uid and the same values, without the team name. An admin SHALL be able to reactivate the team as for any automatic closure.

#### Scenario: An admin reviews a dead-website closure

- **GIVEN** a team closed by the dead-website rule with score 85, 3 website failures, outcome `DNS_FAILURE` and priority 5
- **WHEN** a directory admin lists confirmed candidates
- **THEN** the candidate is auto-confirmed, reviewed by `system`, and its signals show the rule `dead_site`, score 85, 3 failures, `DNS_FAILURE`, priority 5 and a 365-day window

#### Scenario: Undo a dead-website closure

- **GIVEN** a team closed by the dead-website rule
- **WHEN** a directory admin reactivates the candidate
- **THEN** the team's status is `ACTIVE`
- **AND** the dead-website rule never closes the team again

### Requirement: The closure review run applies the dead-website rule to open candidates

While the dead-website rule is enabled, each closure review run SHALL check every open scorecard candidate of an active team against the rule, using the team's stored score and website failures, and close the teams it matches. No AI call SHALL be made.

#### Scenario: The existing queue drains

- **GIVEN** the dead-website rule was just enabled
- **AND** an open scorecard candidate with score 88 for a priority 99 team whose stored website failed 2 checks in a row and that has no alive signal in 365 days
- **WHEN** the closure review runs
- **THEN** the team's status is `INACTIVE` and the candidate is confirmed and auto-confirmed
- **AND** no AI call is made

#### Scenario: The rule is disabled during a run

- **GIVEN** the dead-website rule is disabled
- **AND** the same open candidate
- **WHEN** the closure review runs
- **THEN** the candidate stays open and the team stays `ACTIVE`

### Requirement: No scorecard candidate is opened for an L0 or Rejected team

The system SHALL NOT open or refresh a scorecard candidate for a team with the access level `L0` or `Rejected`. Routing a score for such a team SHALL change nothing.

#### Scenario: A team became L0 during a run

- **GIVEN** a team scored 70 whose access level changed to `L0` before its score was routed
- **WHEN** the score is routed
- **THEN** the team has no open closure candidate

### Requirement: Admins sort and filter closure candidates by team priority

The closure candidate list SHALL include each team's priority. It SHALL accept a filter on one team priority (a whole number from 1 to 99) and a priority sort: priority 1 first, then highest score with candidates without a score last, then newest. Other filters, sorts and the default order SHALL be unchanged. An invalid priority SHALL be refused with 422, like the other list parameters.

#### Scenario: An admin sorts by priority

- **GIVEN** open candidates for a priority 5 team with score 90, a priority 1 team with score 60, a priority 1 team with score 75 and a priority 1 team with an Affinity candidate
- **WHEN** a directory admin lists open candidates sorted by priority
- **THEN** the order is: priority 1 score 75, priority 1 score 60, priority 1 Affinity, priority 5 score 90
- **AND** each item's team has its priority

#### Scenario: An admin filters by priority

- **GIVEN** open candidates for teams with priority 1 and 5, and none with priority 3
- **WHEN** a directory admin lists open candidates with priority 3
- **THEN** the response has no items and a total of 0

#### Scenario: An invalid priority filter

- **WHEN** a directory admin lists closure candidates with priority 0 or `high`
- **THEN** the request is refused with 422

### Requirement: Back-office shows team priority and the closing rule

The back-office closure review page SHALL show each team's priority, offer a priority sort and a priority filter that returns to page 1, and show on an automatic scorecard closure which rule closed the team. A dead-website closure SHALL show its website failures, website outcome, priority and alive-signal window.

#### Scenario: An admin works the important teams first

- **GIVEN** open candidates for teams of priority 1, 3 and 5
- **WHEN** the admin picks the priority sort
- **THEN** the priority 1 candidates come first and each row shows the team priority

#### Scenario: An admin filters to one priority

- **GIVEN** open candidates for teams of priority 1 and 5, and the admin on page 2
- **WHEN** the admin picks priority 1 in the priority filter
- **THEN** only the priority 1 candidates are listed and the page goes back to page 1

#### Scenario: An admin sees a dead-website closure

- **GIVEN** a team closed by the dead-website rule
- **WHEN** an admin opens the Confirmed tab
- **THEN** the candidate shows the automatic badge, the dead-website rule and its website failures, website outcome, priority and alive-signal window

## MODIFIED Requirements

### Requirement: A very high score with strong evidence closes the team without approval

While auto-confirm is enabled, the system SHALL set a team `INACTIVE` without admin approval when its activity score is above the auto-confirm threshold (95 by default, strictly above), the score has at least one strong evidence item with a source URL, and the team's priority is not 1, 2 or 3. It SHALL record a confirmed, auto-confirmed candidate with source `ACTIVITY_SCORECARD` and the score. A priority 1–3 team SHALL get an open candidate instead.

#### Scenario: A 96% score with an official shutdown post

- **GIVEN** auto-confirm is enabled
- **AND** a priority 5 team not marked inactive in Affinity, scored 96 with a strong evidence item linking the team's shutdown announcement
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

#### Scenario: An important team with a shutdown post

- **GIVEN** auto-confirm is enabled
- **AND** a priority 1 team scored 98 with a strong evidence item linking the team's shutdown announcement
- **WHEN** the score is routed
- **THEN** the team has an open closure candidate with score 98 and stays `ACTIVE`

### Requirement: Stale open candidates are closed by the system

The system SHALL dismiss an open candidate, recording the system as reviewer and a note naming the reason, when its evidence is gone on a later run or when the team is no longer checked. For an Affinity candidate, that means the company no longer matches a closure keyword. For a scorecard candidate, it means the team's new score is below the review threshold, or the team's access level is `L0` or `Rejected` when the closure review runs. The team SHALL NOT be changed.

#### Scenario: The Affinity status changes back

- **GIVEN** an open Affinity candidate for a team whose deal status changed from `Portfolio - Inactive` to `Portfolio`
- **WHEN** the closure review runs
- **THEN** the candidate is dismissed by the system with a note that the evidence is gone

#### Scenario: Open scorecard candidates of L0 teams

- **GIVEN** an open scorecard candidate for an `L0` team and an open scorecard candidate for a `Rejected` team
- **WHEN** the closure review runs
- **THEN** both candidates are dismissed by the system with a note that the team is not checked
- **AND** both teams keep their status

#### Scenario: An Affinity candidate of an L0 team

- **GIVEN** an open Affinity candidate for an `L0` team whose deal status still matches a closure keyword
- **WHEN** the closure review runs
- **THEN** the candidate is decided by the Affinity rules as before

#### Scenario: A second run

- **GIVEN** the closure review already dismissed the open scorecard candidates of `L0` teams
- **WHEN** the closure review runs again
- **THEN** no candidate changes for those teams
