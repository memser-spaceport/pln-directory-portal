## MODIFIED Requirements

### Requirement: Update your team, who gets it

The "update your team" email (LAB-3606) SHALL go, through `ActivationEmailService.send` with kind `team-update`, the team's uid, `profilePrompt: false` and `notSeenSince: null`, to the approved current leads of a live team that is not hidden when there is something to show: the views block, or at least one to-do row. A lead with nothing to show SHALL get no email (`nothing-to-show`).

A team hidden from the public (`isTeamHiddenFromPublic`, access level `L0`) SHALL get no email at all, whatever it could show, and the status `hidden-team`: its page answers signed-out visitors with a 404. The leads SHALL be F1's (current lead role; not deleted, not rejected) whose member approval is `APPROVED` or `VERIFIED`, as for M1 (`M1_APPROVED_STATES`, LAB-3565). A lead who is `PENDING` or has no approval row SHALL be reported as `not-approved`.

The views block SHALL show when the team passes F1's viewer minimum (`meetsF1Minimum`: `F1_MIN_VIEWERS`, at least `F1_MIN_SIGNED_IN_VIEWERS` signed in, visitors who were not signed in counted up to `F1_MAX_VISITORS_TOWARD_MIN`). The rows SHALL be, in this order: `focus-areas` when the team has no focus area; `office-hours` when the F4 rule applies to this lead, so two leads of one team can get different rows; `deal` when the F2 rule applies to the team; `events` when the F3 rule applies to the team.

A lead SHALL get at most one email per run: about the team with the most rows, the views block counted as one; then the team with the most viewers, visitors who were not signed in counted up to `F1_MAX_VISITORS_TOWARD_MIN` as in F1's ranking; then by team name. The same lead SHALL get it, about any team, only when none went out to them on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`, 14). The window is per lead so that two teams cannot take turns every week and keep M1 and J3 behind the 7-day gap. After a skip no other team SHALL be tried. A real send SHALL BCC `LABOS_EMAIL` as F1 does.

#### Scenario: Viewers and three things to do

- **GIVEN** a team with 5 viewers, 3 of them signed in, a project, no deal, no upcoming event, no focus area, and a matching event in 10 days
- **WHEN** the run renders
- **THEN** each lead's email has the views block and the rows `focus-areas`, `deal` and `events`

#### Scenario: Too few viewers

- **GIVEN** the same team with 1 viewer
- **WHEN** the run renders
- **THEN** there is no views block, the rows stay, and the subject is "3 ways to keep {Team} up to date"

#### Scenario: Office Hours depends on the lead

- **GIVEN** two leads of one team, and only one has no Office Hours, 2 signed-in profile viewers and `oh.supply.write`
- **WHEN** the run renders
- **THEN** only that lead's email has the `office-hours` row

#### Scenario: Nothing to show

- **GIVEN** a team under the viewer minimum to which no row applies
- **WHEN** the run starts
- **THEN** no lead gets an email and the team's status is `nothing-to-show`

#### Scenario: A lead of two teams

- **GIVEN** a lead of two teams, one with 9 viewers and no rows, the other with 3 rows
- **WHEN** the run starts
- **THEN** the lead gets one email, about the team with 3 rows

#### Scenario: Mailed 10 days ago about another team

- **GIVEN** a lead of two qualifying teams who got this email about the first one 10 days ago
- **WHEN** the run starts
- **THEN** the lead is skipped with `cap` and gets no email about either team

#### Scenario: A lead of two teams over 10 weeks

- **GIVEN** a lead of two teams that qualify every week
- **WHEN** the run starts on 10 Mondays in a row and no other activation email is due
- **THEN** the lead gets the email in weeks 1, 3, 5, 7 and 9

#### Scenario: M1 in a week between

- **GIVEN** the same lead, also due for M1 on Wednesdays
- **WHEN** both run for 10 weeks
- **THEN** M1 goes out in weeks 2 and 7, and the 7-day gap after it moves this email by one week, to weeks 1, 4, 6 and 9

#### Scenario: A hidden team

- **GIVEN** a team with access level `L0` and no focus area
- **WHEN** the run starts or renders
- **THEN** its status is `hidden-team` and no lead gets an email about it

#### Scenario: A lead who is not approved

- **GIVEN** a team with something to show and a lead whose approval is `PENDING`
- **WHEN** the run starts
- **THEN** that lead is reported as `not-approved` and gets no email, and the approved leads still get theirs

### Requirement: Update your team, the email

The subject SHALL be "{N} people viewed {Team} in the last 2 weeks" (F1's subject) with the views block, and "{K} ways to keep {Team} up to date" without it, K being the number of rows ("1 way" for one). The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); with the views block "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date." and F1's viewers card with the role mix, else "Here are {K} things you can do for {Team} now."; the card "Ways to keep {Team}’s profile up to date" with the rows, when there is one (a name ending in "s" takes only the apostrophe: "Protocol Labs’"); the button "Keep your team profile up to date" to the team page; the button "See who viewed {Team}" to the viewers page, only with the views block and unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`; then the shared activation footer. N SHALL be F1's count.

Each row SHALL have an empty circle, a bold title that is the row's link, and one line of detail: "Add focus areas", with "Show what your team works on.", to the team profile; "Set up Office Hours", with "{N} members viewed your profile this month.", to the lead's own profile; "Add a deal for network teams", with "For example, 10% off your product.", to the Deals page; "Add events you’re going to", with "{Event} is in {City} on {dates}." for the team's first matching event (F3's order, place and dates), to the Events section of the team profile (`#events`). Every link of the body SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=team_update`. The email SHALL name no viewer.

#### Scenario: The viewers page is off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false` and the email has the views block
- **WHEN** it is rendered
- **THEN** it has no "See who viewed {Team}"

#### Scenario: An online event

- **GIVEN** the team's first matching event has no place
- **WHEN** the email is rendered
- **THEN** the row says "{Event} is on {dates}."

#### Scenario: The title of the to-do card

- **GIVEN** the teams "Acme" and "Protocol Labs", each with a row
- **WHEN** their emails are rendered
- **THEN** the card titles are "Ways to keep Acme’s profile up to date" and "Ways to keep Protocol Labs’ profile up to date"
