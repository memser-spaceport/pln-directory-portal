## ADDED Requirements

### Requirement: F2 is a rule, not an email

The "Add a deal" rule (F2) SHALL only read: it says whether the item applies to a team, else the first check that failed. It SHALL have no send kind, cron or service route of its own (LAB-3561, LAB-3605). "Update your team" SHALL use it for its deal row and pick the team leads with the F1 lead rule. The F3 ("Add events you're going to") and F4 ("Set up Office Hours") rules SHALL NOT exist (LAB-3640): "Update your team" shows its events row in every email and has no Office Hours row.

#### Scenario: No separate sends

- **WHEN** the registered crons and service routes are listed
- **THEN** none is for F2, and F1, M1 and J3 each have one cron and one run route

### Requirement: Update your team, who gets it

The "update your team" email (LAB-3606) SHALL go, through `ActivationEmailService.send` with kind `team-update`, the team's uid, `profilePrompt: false` and `notSeenSince: null`, to the approved current leads of a live team that is not hidden and that `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` (2) or more different signed-in members viewed in F1's window. The viewers SHALL be F1's (`TeamViewersService.viewerRows`, the last `TEAM_VIEWERS_WINDOW_DAYS`, 60 days): the team's own members, directory admins and deleted or rejected members do not count. Visitors who were not signed in SHALL NOT count toward the 2, and F1's minimum (`meetsF1Minimum`) SHALL NOT apply. A team below it SHALL get no email for any lead and the status `too-few-viewers`, checked after `hidden-team` and before the leads.

A team hidden from the public (`isTeamHiddenFromPublic`, access level `L0`) SHALL get no email at all, whatever it could show, and the status `hidden-team`: its page answers signed-out visitors with a 404. The leads SHALL be F1's (current lead role; not deleted, not rejected) whose member approval is `APPROVED` or `VERIFIED`, as for M1 (`M1_APPROVED_STATES`, LAB-3565). A lead who is `PENDING` or has no approval row SHALL be reported as `not-approved`.

Every email SHALL have the views block and the card with the rows. The rows SHALL be, in this order (LAB-3640): `focus-areas` when the team has no focus area; `deal` when the F2 rule applies to the team, with its product check (`ADD_DEAL_REQUIRES_PRODUCT`; whether this email drops it is open); `events` and `post-news` in every email. The rows SHALL depend only on the team, so every lead of a team gets the same rows. There SHALL be no Office Hours row.

A lead SHALL get at most one email per run: about the team with the most rows that apply (`focus-areas` and `deal`; the views block, `events` and `post-news` are in every email); then the team with the most viewers, visitors who were not signed in counted up to `F1_MAX_VISITORS_TOWARD_MIN` as in F1's ranking; then by team name. The same lead SHALL get it, about any team, only when none went out to them on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`, 14). The window is per lead so that two teams cannot take turns every week and keep M1 and J3 behind the 7-day gap. After a skip no other team SHALL be tried. A real send SHALL BCC `LABOS_EMAIL` as F1 does.

#### Scenario: Viewers and every row

- **GIVEN** a team with 5 viewers, 3 of them signed in, a project, no deal and no focus area
- **WHEN** the run renders
- **THEN** each lead's email has the views block and the rows `focus-areas`, `deal`, `events` and `post-news`, in that order

#### Scenario: Two signed-in viewers and no rule that applies

- **GIVEN** a team with exactly 2 signed-in viewers, no visitors, a focus area and no project
- **WHEN** the run starts
- **THEN** each lead gets the email with the views block and the rows `events` and `post-news`

#### Scenario: A team without a product

- **GIVEN** a team with enough signed-in viewers, no deal and no project that is not deleted
- **WHEN** the run renders
- **THEN** the email has no `deal` row

#### Scenario: Three signed-in viewers

- **GIVEN** a team with 3 signed-in viewers and no visitors, under F1's minimum of 4
- **WHEN** the run starts
- **THEN** each lead gets the email

#### Scenario: One signed-in viewer and many visitors

- **GIVEN** a team with 1 signed-in viewer, 50 visitors who were not signed in, a project, no deal and no focus area
- **WHEN** the run starts or renders
- **THEN** its status is `too-few-viewers`, no lead gets an email and no lead is listed

#### Scenario: No Office Hours row

- **GIVEN** two leads of one team, and only one has no Office Hours, 2 signed-in profile viewers and `oh.supply.write`
- **WHEN** the run renders
- **THEN** both emails have the same rows, and neither has an Office Hours row

#### Scenario: A lead of two teams

- **GIVEN** a lead of two teams with enough signed-in viewers, one with 9 viewers and no rule that applies, the other with 2 viewers and the `focus-areas` and `deal` rows
- **WHEN** the run starts
- **THEN** the lead gets one email, about the team with the `focus-areas` and `deal` rows

#### Scenario: A lead of two teams, one under the viewer rule

- **GIVEN** a lead of two teams, one with 2 signed-in viewers and no rule that applies, the other with 1 signed-in viewer, 50 visitors and the `focus-areas` and `deal` rows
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

### Requirement: Update your team, the email

The subject SHALL be F1's: "{N} people viewed {Team} in the last 2 weeks", and the preheader F1's. "The last 2 weeks" SHALL be F1's fixed `TEAM_VIEWERS_WINDOW_PHRASE` in the subject, the intro and the viewers card: the email SHALL NOT name the 60-day window (`TEAM_VIEWERS_WINDOW_DAYS`) that the viewers are counted in. The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date."; F1's viewers card "{N} viewers in the last 2 weeks" with the role mix; the card with the rows, which every email has, titled "Reach more of the network: add what’s missing to {Team}’s profile"; both card titles in Inter 16/24 medium (500), as F1's card; the button "Keep your team profile up to date" to the team page; the button "See who viewed {Team}" to the viewers page, unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`; then the shared activation footer. N SHALL be F1's count: signed-in viewers and visitors who were not signed in. In every "{Team}’s" a name ending in "s" SHALL take only the apostrophe ("Protocol Labs’").

Each row SHALL start with its icon, drawn 20px square, 2px below the top of the title's 24px line and 12px before the text, from `{WEB_UI}/images/email/<file>` (`TEAM_UPDATE_ICONS` holds the whole file name; email clients draw no SVG): `email-icon-target@3x.png` for focus areas, `email-icon-tag@3x.png` for the deal and `email-icon-calendar-blank@3x.png` for events (Phosphor regular in the link colour #1B4DFF, 60x60 PNGs), and the digest's megaphone `email-icon-megaphone@2x.png` (80x80, already on production) for post news, a stand-in until Figma has an icon. Then a semibold 15/24 title that is the row's link, and one line of detail: "Add focus areas", with "Show what your team works on.", to the team profile; "Add a deal for network teams", with "Increase your product’s reach with a deal, like 10% off.", to the Deals page; "Add your team’s events", with "Add an event your team hosts, speaks at or joins.", to the Events section of the team profile (`#events`); "Post news", with "Want to share something? Post it on the news feed. It can be part of the next LabOS digest that goes to all subscribers.", to the team page with `?post=news`, which opens the team's Post news form, as F1's link does. The events and post news copy is a placeholder until Polina reviews it, and the forum (`/forum`) is the other target under review for post news (LAB-3640). Every link of the body SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=team_update`, after any other query and before any hash. The email SHALL name no viewer.

#### Scenario: The viewers page is off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false`
- **WHEN** the email is rendered
- **THEN** it has no "See who viewed {Team}"

#### Scenario: The title of the to-do card

- **GIVEN** the teams "Acme" and "Protocol Labs", each with a row
- **WHEN** their emails are rendered
- **THEN** the card titles are "Reach more of the network: add what’s missing to Acme’s profile" and "… to Protocol Labs’ profile"

#### Scenario: No rule that applies

- **GIVEN** the team "Acme" with 2 signed-in viewers, a focus area and no deal row
- **WHEN** its email is rendered
- **THEN** the subject is "2 people viewed Acme in the last 2 weeks", and the email has the viewers card, the rows card with only "Add your team’s events" and "Post news", and the buttons

#### Scenario: Post news link

- **GIVEN** the team with uid `t1`
- **WHEN** its email is rendered
- **THEN** "Post news" links to `{WEB_UI}/teams/t1?post=news&utm_source=activation_email&utm_medium=email&utm_campaign=team_update`

#### Scenario: Row icons

- **GIVEN** a team with all four rows
- **WHEN** the email is rendered
- **THEN** the rows start with the target, tag, calendar and megaphone icons, in that order, each 20x20 with an empty alt text, and no row has a clock icon

## MODIFIED Requirements

### Requirement: Update your team, schedule and on-demand run

The email SHALL run from a cron (`ACTIVATION_TEAM_UPDATE_CRON`, default Monday 09:00 `America/New_York`, F1's slot) only when `ACTIVATION_TEAM_UPDATE_ENABLED` is `true` in any letter case, for every live team or only for those in `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` (comma list) when it is set. The run SHALL log, for each lead it tries, the team, its viewer count, the rows and the result, also in a dry run.

`POST v1/service/activation-emails/team-update/run` (service auth) SHALL run it for 1 to 20 given teams, ignoring `ACTIVATION_TEAM_UPDATE_ENABLED` and `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` and keeping every rule. It SHALL report each team's status (`unknown-team`, `hidden-team`, `too-few-viewers`, `no-leads` or `ran`, the first that applies), viewer count, signed-in viewer count and whether the team has enough signed-in viewers (`viewsBlock`), and each lead's rows (the same for every lead of a team, LAB-3640) and result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each approved lead of a team with enough signed-in viewers, with a real stop token for that lead, also inside a repeat window and for each of a lead's teams. A bad body, one without teams, or one with an unknown key SHALL get 400.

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

## REMOVED Requirements

### Requirement: F2, F3 and F4 are rules, not emails

**Reason**: It named the F3 and F4 rules, which are removed (LAB-3640).
**Migration**: "F2 is a rule, not an email" keeps the rule for F2.

### Requirement: Add events rule (F3)

**Reason**: "Update your team" shows its events row in every email (LAB-3640); nothing else used F3.
**Migration**: None: the events row has no rule.

### Requirement: A team that lists an upcoming event (F3)

**Reason**: Part of F3, removed (LAB-3640).
**Migration**: None.

### Requirement: Which events can match (F3)

**Reason**: Part of F3, removed (LAB-3640).
**Migration**: None.

### Requirement: City match (F3)

**Reason**: Part of F3, removed (LAB-3640).
**Migration**: None.

### Requirement: Names that are not a city, and two countries (F3)

**Reason**: Part of F3, removed (LAB-3640).
**Migration**: None.

### Requirement: Focus area match (F3)

**Reason**: Part of F3, removed (LAB-3640).
**Migration**: None.

### Requirement: Place and dates of a matching event (F3)

**Reason**: Part of F3, removed (LAB-3640): the events row names no event.
**Migration**: None.

### Requirement: Set up Office Hours rule (F4)

**Reason**: "Update your team" has no Office Hours row (LAB-3640); nothing else used F4. T3 keeps its own Office Hours checks.
**Migration**: None.

### Requirement: Who counts as a viewer (F4)

**Reason**: Part of F4, removed (LAB-3640).
**Migration**: None.

### Requirement: Who can set up Office Hours (F4)

**Reason**: Part of F4, removed (LAB-3640).
**Migration**: None.

### Requirement: Update your team, recipients

**Reason**: The Office Hours row is gone and the events and post news rows are in every email (LAB-3640).
**Migration**: "Update your team, who gets it".

### Requirement: Update your team, content

**Reason**: New rows, copy, icons and links (LAB-3640).
**Migration**: "Update your team, the email".
