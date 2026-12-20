## REMOVED Requirements

### Requirement: Update your team, who gets it

**Reason**: The email now goes only to leads of a team with 2 or more signed-in viewers, and always has the views block (Vova and Oleg).

**Migration**: See "Update your team, recipients".

### Requirement: Update your team, the email

**Reason**: The email without the views block is dropped: one subject, intro and card title.

**Migration**: See "Update your team, content".

## ADDED Requirements

### Requirement: Update your team, recipients

The "update your team" email (LAB-3606) SHALL go, through `ActivationEmailService.send` with kind `team-update`, the team's uid, `profilePrompt: false` and `notSeenSince: null`, to the approved current leads of a live team that is not hidden and that `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` (2) or more different signed-in members viewed in F1's window. The viewers SHALL be F1's (`TeamViewersService.viewerRows`, the last `TEAM_VIEWERS_WINDOW_DAYS`, 60 days): the team's own members, directory admins and deleted or rejected members do not count. Visitors who were not signed in SHALL NOT count toward the 2, and F1's minimum (`meetsF1Minimum`) SHALL NOT apply. A team below it SHALL get no email for any lead and the status `too-few-viewers`, checked after `hidden-team` and before the leads.

A team hidden from the public (`isTeamHiddenFromPublic`, access level `L0`) SHALL get no email at all, whatever it could show, and the status `hidden-team`: its page answers signed-out visitors with a 404. The leads SHALL be F1's (current lead role; not deleted, not rejected) whose member approval is `APPROVED` or `VERIFIED`, as for M1 (`M1_APPROVED_STATES`, LAB-3565). A lead who is `PENDING` or has no approval row SHALL be reported as `not-approved`.

Every email SHALL have the views block. The rows SHALL be, in this order: `focus-areas` when the team has no focus area; `office-hours` when the F4 rule applies to this lead, so two leads of one team can get different rows; `deal` when the F2 rule applies to the team; `events` when the F3 rule applies to the team. A team with no row SHALL still get the email.

A lead SHALL get at most one email per run: about the team with the most rows, the views block counted as one; then the team with the most viewers, visitors who were not signed in counted up to `F1_MAX_VISITORS_TOWARD_MIN` as in F1's ranking; then by team name. The same lead SHALL get it, about any team, only when none went out to them on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`, 14). The window is per lead so that two teams cannot take turns every week and keep M1 and J3 behind the 7-day gap. After a skip no other team SHALL be tried. A real send SHALL BCC `LABOS_EMAIL` as F1 does.

#### Scenario: Viewers and three things to do

- **GIVEN** a team with 5 viewers, 3 of them signed in, a project, no deal, no upcoming event, no focus area, and a matching event in 10 days
- **WHEN** the run renders
- **THEN** each lead's email has the views block and the rows `focus-areas`, `deal` and `events`

#### Scenario: Two signed-in viewers and nothing to do

- **GIVEN** a team with exactly 2 signed-in viewers, no visitors and no row
- **WHEN** the run starts
- **THEN** each lead gets the email with the views block only

#### Scenario: Three signed-in viewers

- **GIVEN** a team with 3 signed-in viewers and no visitors, under F1's minimum of 4
- **WHEN** the run starts
- **THEN** each lead gets the email

#### Scenario: One signed-in viewer and many visitors

- **GIVEN** a team with 1 signed-in viewer, 50 visitors who were not signed in, and every row
- **WHEN** the run starts or renders
- **THEN** its status is `too-few-viewers`, no lead gets an email and no lead is listed

#### Scenario: Office Hours depends on the lead

- **GIVEN** two leads of one team, and only one has no Office Hours, 2 signed-in profile viewers and `oh.supply.write`
- **WHEN** the run renders
- **THEN** only that lead's email has the `office-hours` row

#### Scenario: A lead of two teams

- **GIVEN** a lead of two teams with enough signed-in viewers, one with 9 viewers and no rows, the other with 3 rows
- **WHEN** the run starts
- **THEN** the lead gets one email, about the team with 3 rows

#### Scenario: A lead of two teams, one under the viewer rule

- **GIVEN** a lead of two teams, one with 2 signed-in viewers and no rows, the other with 1 signed-in viewer, 50 visitors and 3 rows
- **WHEN** the run starts
- **THEN** the lead gets one email, about the first team, and the other one is `too-few-viewers`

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

- **GIVEN** a team with access level `L0`, 9 signed-in viewers and no focus area
- **WHEN** the run starts or renders
- **THEN** its status is `hidden-team` and no lead gets an email about it

#### Scenario: A lead who is not approved

- **GIVEN** a team with enough signed-in viewers and a lead whose approval is `PENDING`
- **WHEN** the run starts
- **THEN** that lead is reported as `not-approved` and gets no email, and the approved leads still get theirs

### Requirement: Update your team, content

The subject SHALL be F1's: "{N} people viewed {Team} in the last 2 weeks", and the preheader F1's. The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date."; F1's viewers card "{N} viewers in the last 2 weeks" with the role mix; the card with the rows, only when there is one, titled "Ways to keep {Team}’s profile up to date"; the button "Keep your team profile up to date" to the team page; the button "See who viewed {Team}" to the viewers page, unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`; then the shared activation footer. N SHALL be F1's count: signed-in viewers and visitors who were not signed in. In every "{Team}’s" a name ending in "s" SHALL take only the apostrophe ("Protocol Labs’").

Each row SHALL have an empty circle, a bold title that is the row's link, and one line of detail: "Add focus areas", with "Show what your team works on.", to the team profile; "Set up Office Hours", with "{N} members viewed your profile this month.", to the lead's own profile; "Add a deal for network teams", with "For example, 10% off your product.", to the Deals page; "Add events you’re going to", with "{Event} is in {City} on {dates}." for the team's first matching event (F3's order, place and dates), to the Events section of the team profile (`#events`). Every link of the body SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=team_update`. The email SHALL name no viewer.

#### Scenario: The viewers page is off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false`
- **WHEN** the email is rendered
- **THEN** it has no "See who viewed {Team}"

#### Scenario: An online event

- **GIVEN** the team's first matching event has no place
- **WHEN** the email is rendered
- **THEN** the row says "{Event} is on {dates}."

#### Scenario: The title of the to-do card

- **GIVEN** the teams "Acme" and "Protocol Labs", each with a row
- **WHEN** their emails are rendered
- **THEN** the card titles are "Ways to keep Acme’s profile up to date" and "Ways to keep Protocol Labs’ profile up to date"

#### Scenario: No row

- **GIVEN** the team "Acme" with 2 signed-in viewers and no row
- **WHEN** its email is rendered
- **THEN** the subject is "2 people viewed Acme in the last 2 weeks", and the email has the viewers card and the buttons and no to-do card

## MODIFIED Requirements

### Requirement: Update your team, schedule and on-demand run

The email SHALL run from a cron (`ACTIVATION_TEAM_UPDATE_CRON`, default Monday 09:00 `America/New_York`, F1's slot) only when `ACTIVATION_TEAM_UPDATE_ENABLED` is `true` in any letter case, for every live team or only for those in `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` (comma list) when it is set. The run SHALL log, for each lead it tries, the team, its viewer count, the rows and the result, also in a dry run.

`POST v1/service/activation-emails/team-update/run` (service auth) SHALL run it for 1 to 20 given teams, ignoring `ACTIVATION_TEAM_UPDATE_ENABLED` and `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` and keeping every rule. It SHALL report each team's status (`unknown-team`, `hidden-team`, `too-few-viewers`, `no-leads` or `ran`, the first that applies), viewer count, signed-in viewer count and whether the team has enough signed-in viewers (`viewsBlock`), and each lead's rows and result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each approved lead of a team with enough signed-in viewers, with a real stop token for that lead, also inside a repeat window and for each of a lead's teams. A bad body, one without teams, or one with an unknown key SHALL get 400.

A sent email SHALL be tracked with `viewerCount` and `rows`.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_TEAM_UPDATE_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no team is read and no email is sent

#### Scenario: Dry run by default

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** the run starts for a team with enough signed-in viewers
- **THEN** the log names the lead, the team and the rows, and nothing is sent or recorded

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "teamUids": ["t1"], "renderonly": true }`
- **THEN** it answers 400 and runs nothing
