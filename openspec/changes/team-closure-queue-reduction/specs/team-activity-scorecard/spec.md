# Spec Delta

## ADDED Requirements

### Requirement: AI calls go in team priority order

Within a run, the system SHALL make AI calls in team priority order (1 first, 99 last). Within one priority, the existing order SHALL hold: never-scored teams and teams with a new suspicious result first, then rescores, oldest AI score first.

#### Scenario: Important teams first

- **GIVEN** a cap of 1 and two never-scored teams with a suspicious website, one priority 5 and one priority 1
- **WHEN** the scorecard run executes
- **THEN** the priority 1 team is AI-scored
- **AND** the priority 5 team stays eligible for the next run

#### Scenario: Rescores still wait within one priority

- **GIVEN** a cap of 1, a priority 5 team last AI-scored 31 days ago and a never-scored priority 5 team
- **WHEN** the scorecard run executes
- **THEN** the never-scored team is AI-scored

## MODIFIED Requirements

### Requirement: Every checked active team has a scorecard

The system SHALL keep one scorecard per active team, except teams with the access level `L0` or `Rejected`, which are not checked. A team with no access level SHALL be checked. A scorecard holds a whole-number "chance inactive" score from 0 to 100, the signals behind the score, which check step produced it, when the team was last checked, and when it was last scored by AI. A team without a score SHALL show as not scored, never as 0.

#### Scenario: A checked team shows its percentage

- **GIVEN** an active team not marked inactive in Affinity that the scorecard run has checked
- **WHEN** a directory admin lists scorecards
- **THEN** the team's row shows its score as a percentage, its signals and its check time

#### Scenario: A team whose AI call failed

- **GIVEN** a team whose only scoring step was the AI call, and that call failed
- **WHEN** a directory admin lists scorecards
- **THEN** the team shows as not scored
- **AND** no closure candidate is created for it

#### Scenario: An L0 team is not checked

- **GIVEN** an active team with the access level `L0` and no scorecard
- **WHEN** a full scorecard run completes
- **THEN** the team has no scorecard, no website check and no AI call

#### Scenario: A Rejected team is not checked

- **GIVEN** an active team with the access level `Rejected` that has a scorecard from an earlier run
- **WHEN** a full scorecard run completes
- **THEN** the team's scorecard keeps its earlier check time

#### Scenario: A team with no access level

- **GIVEN** an active team whose access level is empty
- **WHEN** a full scorecard run completes
- **THEN** the team has a check time from this run

### Requirement: A full run checks every active team

A full run SHALL check every active team, except a team with the access level `L0` or `Rejected`, a team with an open Affinity candidate, or one that another run is working on. A team the AI limit leaves out SHALL still get its alive-signal and website check. When a run cannot take every team, it SHALL take them in team priority order (1 first, 99 last), then never-checked teams, then the oldest check.

#### Scenario: More than 2,000 active teams

- **GIVEN** 2,125 active teams, none with the access level `L0` or `Rejected`, an open Affinity candidate or in another run
- **WHEN** a full run completes
- **THEN** all 2,125 teams have a check time from this run

#### Scenario: Only L0 and Rejected teams are active

- **GIVEN** every active team has the access level `L0` or `Rejected`
- **WHEN** a full run starts
- **THEN** the run claims no team and makes no website check or AI call

#### Scenario: The run limit is reached

- **GIVEN** a run that can take 2 teams, and 3 active teams: priority 5 never checked, priority 1 checked last month, priority 99 never checked
- **WHEN** the run claims teams
- **THEN** it takes the priority 1 team and the priority 5 team

### Requirement: A team with an unreachable website and no announcement goes to admin review

The system SHALL leave the team status unchanged when a team scores at or above the review threshold on weak evidence only, such as an unreachable website and no recent activity. The team SHALL get an open closure candidate, also while auto-confirm is enabled. The only exception is the dead-website auto-close rule of closure review, which closes a low-priority team when a repeated website failure, a high score and a year without alive signals agree.

#### Scenario: The Mosaia case

- **GIVEN** auto-confirm is enabled
- **AND** an active team with no alive signal, no Affinity link and a website that fails to connect
- **WHEN** the AI search finds no shutdown announcement and scores the team 72
- **THEN** the team has an open closure candidate with score 72 and its evidence
- **AND** the team's status stays `ACTIVE` until an admin confirms

#### Scenario: The dead-website rule is off

- **GIVEN** the dead-website auto-close rule is disabled
- **AND** a priority 5 team with no alive signal in a year and a website that failed 3 checks in a row
- **WHEN** the AI search finds no shutdown announcement and scores the team 88
- **THEN** the team has an open closure candidate with score 88
- **AND** the team's status stays `ACTIVE`
