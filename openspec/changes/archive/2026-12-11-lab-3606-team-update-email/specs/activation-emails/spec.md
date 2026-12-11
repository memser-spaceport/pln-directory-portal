## RENAMED Requirements

- FROM: `### Requirement: LabOS gets a copy of F1 and M1 only`
- TO: `### Requirement: LabOS gets a copy of F1, M1 and "Update your team" only`

## MODIFIED Requirements

### Requirement: LabOS gets a copy of F1, M1 and "Update your team" only

A real send of F1 (`team-viewers`), M1 (`member-viewers`) or "Update your team" (`team-update`, LAB-3606) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3 SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, no email SHALL have a BCC.

#### Scenario: M1 copies LabOS

- **GIVEN** `LABOS_EMAIL` is `labos@example.com`
- **WHEN** M1 is sent to a member whose email is not that address
- **THEN** the email BCCs `labos@example.com`

#### Scenario: The recipient is LabOS

- **GIVEN** `LABOS_EMAIL` is the recipient's email
- **WHEN** F1 or M1 is sent to that member
- **THEN** the email has no BCC

#### Scenario: J3

- **GIVEN** `LABOS_EMAIL` is set
- **WHEN** J3 is sent
- **THEN** the email has no BCC

#### Scenario: Update your team

- **GIVEN** `LABOS_EMAIL` is `labos@example.com`
- **WHEN** "Update your team" is sent to a lead whose email is not that address
- **THEN** the email BCCs `labos@example.com`

### Requirement: Seven-day gap between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, J3, M1, "Update your team" and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); "Update your team" (LAB-3606) for the same member, whatever the team, only when none went out on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`); J3 (`J3_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, 09:00 UTC). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted.

#### Scenario: F1 yesterday, M1 today

- **GIVEN** a member got F1 yesterday
- **WHEN** M1 is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: M1 yesterday, F1 today

- **GIVEN** a member got M1 yesterday
- **WHEN** F1 is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: Next week's run

- **GIVEN** a member got F1 on Monday at 09:00:40 UTC, and M1 was skipped with `cap` on Wednesday
- **WHEN** the runs of the next week start at 09:00:00 UTC
- **THEN** F1 about another team goes out on Monday, and M1, skipped again on Wednesday by that F1, goes out the Wednesday after

#### Scenario: Seven days minus one minute

- **GIVEN** a member's last activation email went out 7 days minus 1 minute ago, 7 UTC dates before today
- **WHEN** an activation email is sent for that member
- **THEN** it is sent

#### Scenario: Six days and 23 hours over midnight

- **GIVEN** a member's last activation email went out at 00:30 UTC 6 UTC dates ago
- **WHEN** an activation email is sent for that member at 23:30 UTC today
- **THEN** it is skipped with reason `cap`

#### Scenario: Opted out before the next run

- **GIVEN** M1 was skipped with `cap` this week, and the member turns activation emails off
- **WHEN** M1 runs next week
- **THEN** it is skipped with reason `opted-out`

#### Scenario: M1 eight days after the last M1

- **GIVEN** a member got M1 8 days ago and no other activation email since
- **WHEN** M1 is sent for that member
- **THEN** it is skipped with reason `cap`; J3 8 days after a J3 is skipped the same way

#### Scenario: No 90-day cap

- **GIVEN** a member got F1 40 days ago
- **WHEN** J3 or M1 is sent for that member
- **THEN** it is sent

#### Scenario: SES fails

- **WHEN** SES rejects an activation email
- **THEN** the result is `failed` and no send row is left for it

## ADDED Requirements

### Requirement: Update your team, who gets it

The "update your team" email (LAB-3606) SHALL go, through `ActivationEmailService.send` with kind `team-update`, the team's uid, `profilePrompt: false` and `notSeenSince: null`, to the approved current leads of a live team that is not hidden when there is something to show: the views block, or at least one row of "Things you can do". A lead with nothing to show SHALL get no email (`nothing-to-show`).

A team hidden from the public (`isTeamHiddenFromPublic`, access level `L0`) SHALL get no email at all, whatever it could show, and the status `hidden-team`: its page answers signed-out visitors with a 404. The leads SHALL be F1's (current lead role; not deleted, not rejected) whose member approval is `APPROVED` or `VERIFIED`, as for M1 (`M1_APPROVED_STATES`, LAB-3565). A lead who is `PENDING` or has no approval row SHALL be reported as `not-approved`.

The views block SHALL show when the team passes F1's viewer minimum (`meetsF1Minimum`: `F1_MIN_VIEWERS`, at least `F1_MIN_SIGNED_IN_VIEWERS` signed in, visitors who were not signed in counted up to `F1_MAX_VISITORS_TOWARD_MIN`). The rows SHALL be, in this order: `deal` when the F2 rule applies to the team; `events` when the F3 rule applies to the team; `office-hours` when the F4 rule applies to this lead, so two leads of one team can get different rows; `focus-areas` when the team has no focus area.

A lead SHALL get at most one email per run: about the team with the most rows, the views block counted as one; then the team with the most viewers, visitors who were not signed in counted up to `F1_MAX_VISITORS_TOWARD_MIN` as in F1's ranking; then by team name. The same lead SHALL get it, about any team, only when none went out to them on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`, 14). The window is per lead so that two teams cannot take turns every week and keep M1 and J3 behind the 7-day gap. After a skip no other team SHALL be tried. A real send SHALL BCC `LABOS_EMAIL` as F1 does.

#### Scenario: Viewers and three things to do

- **GIVEN** a team with 5 viewers, 3 of them signed in, a project, no deal, no upcoming event, no focus area, and a matching event in 10 days
- **WHEN** the run renders
- **THEN** each lead's email has the views block and the rows `deal`, `events` and `focus-areas`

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

The subject SHALL be "{N} people viewed {Team} in the last 2 weeks" (F1's subject) with the views block, and "{K} ways to keep {Team} up to date" without it, K being the number of rows ("1 way" for one). The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); with the views block "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date." and F1's viewers card with the role mix, else "Here are {K} things you can do for {Team} now."; the card "Things you can do" with the rows, when there is one; the button "Keep your team profile up to date" to the team page; the button "See who viewed {Team}" to the viewers page, only with the views block and unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`; then the shared activation footer. N SHALL be F1's count.

Each row SHALL have an empty circle, a title that is the row's link, and one line of detail: "Add a deal for network teams", with "For example, 10% off your product.", to the Deals page; "Add events you’re going to", with "{Event} is in {City} on {dates}." for the team's first matching event (F3's order, place and dates), to the Events section of the team profile (`#events`); "Set up Office Hours", with "{N} members viewed your profile this month.", to the lead's own profile; "Add focus areas", with "Show what your team works on.", to the team profile. Every link of the body SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=team_update`. The email SHALL name no viewer.

#### Scenario: The viewers page is off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false` and the email has the views block
- **WHEN** it is rendered
- **THEN** it has no "See who viewed {Team}"

#### Scenario: An online event

- **GIVEN** the team's first matching event has no place
- **WHEN** the email is rendered
- **THEN** the row says "{Event} is on {dates}."

### Requirement: Update your team, schedule and on-demand run

The email SHALL run from a cron (`ACTIVATION_TEAM_UPDATE_CRON`, default Monday 09:00 `America/New_York`, F1's slot) only when `ACTIVATION_TEAM_UPDATE_ENABLED` is `true` in any letter case, for every live team or only for those in `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` (comma list) when it is set. The run SHALL log, for each lead it tries, the team, whether the views block shows, the rows and the result, also in a dry run.

`POST v1/service/activation-emails/team-update/run` (service auth) SHALL run it for 1 to 20 given teams, ignoring `ACTIVATION_TEAM_UPDATE_ENABLED` and `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` and keeping every rule. It SHALL report each team's status (`unknown-team`, `hidden-team`, `no-leads`, `nothing-to-show` or `ran`), viewer count and whether the views block shows, and each lead's rows and result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each lead with something to show, with a real stop token for that lead, also inside a repeat window and for each of a lead's teams. A bad body, one without teams, or one with an unknown key SHALL get 400.

A sent email SHALL be tracked with `viewsBlock`, `viewerCount` and `rows`.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_TEAM_UPDATE_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no team is read and no email is sent

#### Scenario: Dry run by default

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** the run starts for a team with something to show
- **THEN** the log names the lead, the team and the rows, and nothing is sent or recorded

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "teamUids": ["t1"], "renderonly": true }`
- **THEN** it answers 400 and runs nothing
