# team-activity-scorecard Specification

## Purpose

Estimates, for every active LabOS team, the chance that the team has stopped operating, from cheap signals first and an AI web search only when needed. Teams that score high enough go to closure review.

## Requirements

### Requirement: Every checked active team has a scorecard

The system SHALL keep one scorecard per active team. It holds a whole-number "chance inactive" score from 0 to 100, the signals behind the score, which check step produced it, when the team was last checked, and when it was last scored by AI. A team without a score SHALL show as not scored, never as 0.

#### Scenario: A checked team shows its percentage

- **GIVEN** an active team not marked inactive in Affinity that the scorecard run has checked
- **WHEN** a directory admin lists scorecards
- **THEN** the team's row shows its score as a percentage, its signals and its check time

#### Scenario: A team whose AI call failed

- **GIVEN** a team whose only scoring step was the AI call, and that call failed
- **WHEN** a directory admin lists scorecards
- **THEN** the team shows as not scored
- **AND** no closure candidate is created for it

### Requirement: Free alive signals settle a team without paid checks

The system SHALL mark a team alive, with a low score and no website or AI call, when the database shows recent activity. Recent activity means any of: a team news item, a job opening seen live, a member's profile edit, an event guest record, or Affinity contact, each within a configured window. The alive signal used SHALL be shown on the scorecard.

#### Scenario: A team with recent news

- **GIVEN** an active team with a news item dated 20 days ago
- **WHEN** the scorecard run checks the team
- **THEN** the scorecard has a low score and names the news item as the alive signal
- **AND** no AI call is made for the team

### Requirement: The website check records why a site looks dead

For a team with no alive signal and a website, the system SHALL fetch the website and record the result. The result is one of: reachable, DNS failure, connection error, HTTP 404/410/5xx, a parked or for-sale domain, a redirect to an unrelated domain, or shutdown or acquisition wording on the page. A team SHALL count as unreachable only after two failed checks in a row.

#### Scenario: A transient outage

- **GIVEN** a team whose website was reachable on the previous run
- **WHEN** the website returns HTTP 503 on this run
- **THEN** the scorecard records the failure and a count of 1 failure in a row
- **AND** the team is not treated as unreachable

#### Scenario: A parked domain

- **GIVEN** a team whose website now shows a "this domain is for sale" page
- **WHEN** the scorecard run checks the team
- **THEN** the scorecard records a parked-domain signal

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

### Requirement: The scorecard runs on a schedule

The system SHALL run the scorecard on a configurable schedule, monthly by default. It SHALL run only when the scorecard job is enabled in the environment. Only one run SHALL execute at a time across API instances. A directory admin SHALL be able to trigger a run on demand.

#### Scenario: The default schedule is monthly

- **GIVEN** the scorecard job is enabled and no schedule override is set
- **WHEN** 06:00 UTC on the 1st of a month is reached
- **THEN** the scorecard runs once and does not run again until the 1st of the next month

#### Scenario: The job is disabled

- **GIVEN** the scorecard job is not enabled in the environment
- **WHEN** the schedule fires
- **THEN** no team is checked and no AI call is made

#### Scenario: An admin triggers a run

- **WHEN** a directory admin triggers a scorecard run
- **THEN** the run executes even if the scheduled job is disabled

### Requirement: Admins list scorecards

The system SHALL let a directory admin list scorecards with the team (uid, name, logo, status), the score, signals, AI evidence and check times. The list SHALL be sortable by score and filterable by team name and minimum score, with pagination. The response SHALL include the configured automatic closure threshold. A caller who is not a directory admin SHALL be refused.

#### Scenario: Highest risk first

- **GIVEN** teams with scores 97, 60 and 5
- **WHEN** a directory admin lists scorecards sorted by score
- **THEN** the rows come back in the order 97, 60, 5

#### Scenario: A member is refused

- **WHEN** a signed-in member who is not a directory admin lists scorecards
- **THEN** the request is refused with 401 or 403

### Requirement: Admins see scorecards in back-office

The back-office closure review page SHALL have a Scorecards tab that lists teams with their score as a percentage, the signals, the AI summary and evidence links, and the last check time. The list SHALL show 20 teams per page with page controls, and a change of search, minimum score or sort SHALL return to the first page. The highest score filter and the red score color SHALL use the configured automatic closure threshold.

#### Scenario: An admin opens the Scorecards tab

- **GIVEN** an admin on the back-office closure review page
- **WHEN** the admin opens the Scorecards tab
- **THEN** each scored team shows its percentage and its evidence links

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
