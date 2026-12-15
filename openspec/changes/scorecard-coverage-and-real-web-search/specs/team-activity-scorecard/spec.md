# Spec Delta

## ADDED Requirements

### Requirement: An AI score requires a completed web search

The system SHALL store an AI score only when at least one web search completed during the scoring call. A search that completes with no results counts. When no search completed, the system SHALL treat the call as failed: it keeps the previous score, does not route the team to closure review, and leaves the team eligible for the next run.

#### Scenario: The model answers without searching

- **GIVEN** a team with no AI score
- **WHEN** the AI returns a score but no web search ran
- **THEN** the team stays not scored
- **AND** no closure candidate is created for it
- **AND** the run counts the call as failed

#### Scenario: Every search fails

- **GIVEN** a team with no AI score
- **WHEN** every web search in the call returns an error
- **THEN** the team stays not scored and is eligible for the next run

#### Scenario: A search with no results

- **GIVEN** a team whose name returns no web results
- **WHEN** the search completes and the AI returns a score of 60
- **THEN** the score is stored and routed to closure review

### Requirement: A full run checks every active team

A full run SHALL check every active team, except a team with an open Affinity candidate or one that another run is working on. A team the AI limit leaves out SHALL still get its alive-signal and website check.

#### Scenario: More than 2,000 active teams

- **GIVEN** 2,125 active teams, none with an open Affinity candidate or in another run
- **WHEN** a full run completes
- **THEN** all 2,125 teams have a check time from this run

### Requirement: A team with an unreachable website and no announcement goes to admin review

The system SHALL leave the team status unchanged when a team scores at or above the review threshold on weak evidence only, such as an unreachable website and no recent activity. The team SHALL get an open closure candidate, also while auto-confirm is enabled.

#### Scenario: The Mosaia case

- **GIVEN** auto-confirm is enabled
- **AND** an active team with no alive signal, no Affinity link and a website that fails to connect
- **WHEN** the AI search finds no shutdown announcement and scores the team 72
- **THEN** the team has an open closure candidate with score 72 and its evidence
- **AND** the team's status stays `ACTIVE` until an admin confirms

### Requirement: A strong evidence link points to a page that was found

The system SHALL keep evidence as strong only when its URL is a page the web search returned in that scoring call, or the team's own website when the website check found shutdown wording there. Evidence with any other URL SHALL be stored as weak, with its URL kept.

#### Scenario: Strong evidence with a URL the search did not return

- **GIVEN** an AI answer with score 97 and a shutdown announcement whose URL is not among the search results and is not the team's website
- **WHEN** the score is stored and routed with auto-confirm enabled
- **THEN** the evidence item is stored as weak
- **AND** the team has an open closure candidate and stays `ACTIVE`

#### Scenario: Shutdown wording on the team's own website

- **GIVEN** a team whose website check found the phrase `we are shutting down`
- **WHEN** the AI marks that page as an official announcement
- **THEN** the evidence item is stored as strong

## MODIFIED Requirements

### Requirement: AI scoring runs only where it is needed, within limits

The system SHALL run the AI web-search scoring only for two kinds of team: one with a suspicious website result, or one with no alive signal and no AI score within the rescore window (30 days by default). A run SHALL make at most the configured number of AI calls, 500 by default. Never-scored teams and teams with a new suspicious result SHALL go before rescores. A team SHALL NOT be AI-scored twice within the rescore window unless its website result changed.

#### Scenario: The per-run cap

- **GIVEN** 80 never-scored teams eligible for AI scoring and a cap of 50
- **WHEN** the scorecard run executes
- **THEN** exactly 50 AI calls are made, suspicious-website teams first
- **AND** the other 30 stay eligible for the next run

#### Scenario: A recently scored team

- **GIVEN** a team AI-scored 10 days ago whose website result has not changed
- **WHEN** the scorecard run executes
- **THEN** no AI call is made for the team

#### Scenario: Rescores do not block never-scored teams

- **GIVEN** a cap of 50, 50 suspicious teams last AI-scored 31 days ago with the same website result, and 50 never-scored teams with a reachable website
- **WHEN** the scorecard run executes
- **THEN** the 50 never-scored teams are AI-scored
- **AND** the 50 rescores stay eligible for the next run

#### Scenario: No limit is configured

- **GIVEN** no AI call limit is set in the environment and 600 eligible teams
- **WHEN** the scorecard run executes
- **THEN** 500 AI calls are made

### Requirement: An AI score comes with classified evidence

An AI score SHALL include a short summary and a list of evidence items. Each item has a kind, a strength (strong or weak), a source URL when one exists, and a date when known. Strong evidence SHALL be limited to two kinds, each with a source URL: an official closure, shutdown or sunset announcement, or an acquisition after which the product no longer runs on its own. An acquisition alone SHALL NOT be strong.

#### Scenario: An acquired team that keeps operating

- **GIVEN** a team acquired last year that still runs its product under its own name
- **WHEN** the AI scores the team
- **THEN** the acquisition is recorded as weak evidence

#### Scenario: Strong evidence without a URL

- **GIVEN** an AI answer that marks evidence strong but gives no source URL
- **WHEN** the score is stored
- **THEN** the evidence item is stored as weak
