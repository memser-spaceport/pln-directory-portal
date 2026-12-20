# Spec Delta

## ADDED Requirements

### Requirement: LabOS gets a copy of F1 and M1 only

A real send of F1 (`team-viewers`) or M1 (`member-viewers`) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3 SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, F1 and M1 SHALL have no BCC.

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

### Requirement: Seven-day gap between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, J3, M1 and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); J3 (`J3_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, 09:00 UTC). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted. An F1 send SHALL BCC `LABOS_EMAIL` when that value is set and it is not the recipient address; no other kind is copied.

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

### Requirement: F2, F3 and F4 are rules, not emails

The "Add a deal" (F2), "Add events you're going to" (F3) and "Set up Office Hours" (F4) rules SHALL only read: they say whether an item applies, else the first check that failed. None of them SHALL have a send kind, a cron or a service route of its own (LAB-3561, LAB-3605). The email that uses a rule SHALL pick the team leads with the F1 lead rule.

#### Scenario: No separate sends

- **WHEN** the registered crons and service routes are listed
- **THEN** none is for F2, F3, F4 or T2, and F1, M1 and J3 each have one cron and one run route

### Requirement: Add a deal rule (F2)

The rule (LAB-3598) SHALL apply to a team that is not `INACTIVE` and passes these checks, in this order: its access level is not `L0` (else `not-network-team`); it maintains at least one project that is not deleted (else `no-product`); it has no listed deal (else `deal-listed`); it has no submission waiting for review (else `deal-submitted`). An `INACTIVE` or unknown team SHALL be left out.

#### Scenario: Team with a product and no deal

- **GIVEN** an `L1` team, or one with no access level, that maintains a project and has no deal and no submission
- **WHEN** the rule is read
- **THEN** it applies

#### Scenario: Not a network team, or no product

- **GIVEN** an `L0` team with a product, and an `L1` team whose only project is deleted
- **WHEN** the rule is read for both
- **THEN** it applies to neither (`not-network-team`, `no-product`)

### Requirement: What counts as a deal of the team (F2)

A listed deal SHALL be a `Deal` in `DRAFT` or `ACTIVE` with the team as vendor, or an `APPROVED` `DealSubmission` with the team as author. A submission waiting for review SHALL be an `OPEN` `DealSubmission` with the team as author or vendor. A listed `Deal` or an `OPEN` submission with no vendor team SHALL count for the team whose name equals its vendor name, both trimmed and without letter case.

#### Scenario: Team with a deal

- **GIVEN** a team with a product and a deal in `DRAFT` or `ACTIVE`
- **WHEN** the rule is read
- **THEN** it does not apply (`deal-listed`); with only a `DEACTIVATED` deal it applies

#### Scenario: Submission waiting for review

- **GIVEN** a team with a product and an `OPEN` deal submission
- **WHEN** the rule is read
- **THEN** it does not apply (`deal-submitted`); with only a `REJECTED` submission it applies

#### Scenario: Deal linked to no team

- **GIVEN** a team "Acme" with a product, and an `ACTIVE` deal with the vendor name " acme" and no vendor team
- **WHEN** the rule is read
- **THEN** it does not apply to Acme (`deal-listed`); an `OPEN` submission with only that vendor name gives `deal-submitted`

#### Scenario: Approved submission

- **GIVEN** a team with a product whose own submission is `APPROVED`
- **WHEN** the rule is read
- **THEN** it does not apply (`deal-listed`)

### Requirement: Add events rule (F3)

The rule (LAB-3599) SHALL apply to a team that is not `INACTIVE` and passes these checks, in this order: it has a matching event (else `no-matching-events`); a logged-out visitor can open its profile, so its access level is not `L0` (else `team-not-public`); it lists no upcoming event (else `lists-events`). It SHALL give every matching event, city matches before focus area matches, each soonest first. An `INACTIVE` or unknown team SHALL be left out.

#### Scenario: City match

- **GIVEN** Acme's location is "Lisbon, Portugal", it lists no upcoming event, and an approved event of the gathering "lisbon" starts in 10 days
- **WHEN** the rule is read
- **THEN** it applies to Acme, with that event

#### Scenario: A team that is not public

- **GIVEN** an event in Acme's city starts in 10 days and Acme's access level is `L0`
- **WHEN** the rule is read
- **THEN** it does not apply (`team-not-public`); with access level `L1` or none, it applies

### Requirement: A team that lists an upcoming event (F3)

A team SHALL count as listing an upcoming event when the Events section of its profile has one (a current team member going to a visible event that has not ended, with `showOnProfile` true), or when the team itself is associated with such an event (`PLEventAssociation`, for example as host).

#### Scenario: The team lists an upcoming event

- **GIVEN** an event in Acme's city starts in 10 days, and a current Acme member is going to another event that has not ended, shown on their profile
- **WHEN** the F3 rule is read
- **THEN** it does not apply (`lists-events`)

#### Scenario: The team hosts an event

- **GIVEN** Acme hosts a visible event that has not ended, and no member is marked as going
- **WHEN** the F3 rule is read
- **THEN** it does not apply (`lists-events`)

### Requirement: Which events can match (F3)

A matching event SHALL be approved and not deleted, start after now and within the next 30 days (`F3_EVENT_WINDOW_DAYS`), belong to a gathering (without one nobody can be marked as going), and match the team by city or by focus area. There SHALL be no attendance threshold. An event with format `VIRTUAL` SHALL NOT match by city.

#### Scenario: More than 30 days out

- **GIVEN** the only event in Acme's city starts in 31 days
- **WHEN** the F3 rule is read
- **THEN** it does not apply (`no-matching-events`)

### Requirement: City match (F3)

The city of one of the team's locations (`location`, `locations`) SHALL be the city of the gathering, of the event's place, or of the venue address. The city of a label is its text up to the first comma; a venue address can give more than one, each comma-separated part without its words that contain a digit. Names SHALL be compared without letter case, accents and repeated spaces, and after a small alias map ("New York City" and "NYC" are New York, "Bengaluru" is Bangalore, "Lisboa" is Lisbon, "DC" is Washington).

#### Scenario: City only in the venue address

- **GIVEN** Acme's location is "San Francisco, United States" and an event of the gathering "USA" at "415 Mission St, San Francisco, CA 94105, USA" starts in 4 days
- **WHEN** the F3 rule is read
- **THEN** it applies to Acme, with that event, and not to a team whose location is "USA"

#### Scenario: Another name of the city

- **GIVEN** Acme's location is "New York City, NY, United States" and an event of the gathering "new york" starts in 10 days
- **WHEN** the F3 rule is read
- **THEN** it applies to Acme, with that event

### Requirement: Names that are not a city, and two countries (F3)

Not a city: "Others", a country name, also a short, old or common one ("USA", "Turkey", "England"), and a US state. A city-state such as Singapore SHALL stay a city. "New York" and "Washington" SHALL be the city, except as the last part of an address before the country when an earlier part without a number can be the city ("Rochester, New York 14604").

When both sides name a country and the countries differ, the city SHALL NOT match. The country is the last part of the label that names one, else the one stored with the gathering or the place. A US state means the United States. A side that names no country SHALL match any.

#### Scenario: Same city name in another country

- **GIVEN** Acme's location is "Cambridge, MA" and an event of the gathering "Cambridge, United Kingdom" starts in 10 days
- **WHEN** the F3 rule is read
- **THEN** it does not apply to Acme; a team in "London, Canada" still matches a gathering "London" with no country

#### Scenario: State in the venue address

- **GIVEN** Acme's location is "New York, United States" and an event of the gathering "USA" at "10 Main St, Rochester, New York 14604, USA" starts in 10 days
- **WHEN** the F3 rule is read
- **THEN** it does not apply to Acme

### Requirement: Focus area match (F3)

One of the event's tags SHALL equal, without letter case, the title of one of the team's focus areas or of its top-level area. The events portal's codes SHALL be read as `FA1` Digital Human Rights, `FA2` Economies & Governance, `FA3` AI & Robotics and `FA4` Neurotech.

#### Scenario: Focus area match

- **GIVEN** Acme has the focus area "Robotics" under "AI & Robotics", no location, and an event tagged `FA3` starts in 10 days
- **WHEN** the F3 rule is read
- **THEN** it applies to Acme, with that event

### Requirement: Place and dates of a matching event (F3)

A matching event SHALL carry the place to name: the city the team shares with the event, in the team's spelling; for a focus area match, the gathering, or the city of the event's place when the gathering is not a city; none for an online event or an event with no known place. Its dates SHALL be in the event's own time zone, else its gathering's, else UTC.

#### Scenario: Dates in one month

- **GIVEN** an event in Lisbon on Dec 9 to 11 that matches Acme, whose location is "Lisbon"
- **WHEN** its place and dates are read
- **THEN** they are "Lisbon" and "Dec 9–11"

### Requirement: Set up Office Hours rule (F4)

The rule (LAB-3596) SHALL apply to a member, not a team, who passes these checks, in this order: exists and is not deleted (else `unknown-member`); is not `Rejected` or `REJECTED` (else `rejected`); is a current lead of a live team by the F1 rule (else `not-team-lead`); has null or blank `officeHours` (else `has-office-hours`); has 2 (`F4_MIN_VIEWERS`) or more different viewers (else `too-few-viewers`); can set up Office Hours (else `no-office-hours-access`).

#### Scenario: Team lead with 2 viewers

- **GIVEN** a team lead with no Office Hours whose profile 2 different signed-in members viewed in the last 30 days
- **WHEN** the rule is read
- **THEN** it applies to them

#### Scenario: Has Office Hours

- **GIVEN** a team lead with an Office Hours link and 5 viewers
- **WHEN** the rule is read
- **THEN** it does not apply (`has-office-hours`)

#### Scenario: Not a team lead

- **GIVEN** a member with no Office Hours and 5 viewers who leads no team, whose lead role has ended, or whose only team is `INACTIVE`
- **WHEN** the rule is read
- **THEN** it does not apply (`not-team-lead`)

### Requirement: Who counts as a viewer (F4)

The viewers SHALL be the signed-in viewers M1 uses (`member-viewers` MV-1: `MemberProfileViewDay` rows of the last 30 UTC days, without the member's own views and without deleted or rejected viewers). Visitors who were not signed in SHALL NOT count.

#### Scenario: One viewer

- **GIVEN** a team lead with no Office Hours whose profile 1 signed-in member viewed on two days, and 5 visitors who were not signed in
- **WHEN** the F4 rule is read
- **THEN** it does not apply (`too-few-viewers`)

### Requirement: Who can set up Office Hours (F4)

A member SHALL count as able to set up Office Hours when they hold the effective `oh.supply.write` permission (access-control-v2: policies and direct grants) or are a directory admin. A failed lookup SHALL be logged and count as no.

#### Scenario: Cannot set up Office Hours

- **GIVEN** a team lead with no Office Hours and 2 viewers, without `oh.supply.write`, who is not a directory admin
- **WHEN** the F4 rule is read
- **THEN** it does not apply (`no-office-hours-access`)

#### Scenario: Directory admin without the permission

- **GIVEN** a directory admin who leads a team, has no Office Hours and 2 viewers, and does not hold `oh.supply.write`
- **WHEN** the F4 rule is read
- **THEN** it applies to them

## MODIFIED Requirements

### Requirement: 90-day pause after a profile update

For a profile-prompt email (`profilePrompt: true`, today J3 and M1), a member whose `profileUpdatedAt` is within 90 days SHALL be skipped with reason `profile-updated`. For a profile-prompt email about a team (`teamUid` given), the team's `profileUpdatedAt` within 90 days SHALL also skip it. F1 is not a profile-prompt email (LAB-3534): a recent update of the lead's profile or of the team profile SHALL NOT skip it. `MemberActivity.profileUpdatedAt` SHALL be set when the signed-in member edits their own profile through the app: `PUT v1/member/:uid`, `PATCH v1/members/:uid`, `PATCH members/:uid/self-role`, `DELETE members/:uid/image`, `PUT members/:uid/investor-profile`, the `v1/member-experiences` create, update and delete routes, and `POST members/:uid/cv-imports/apply`. `TeamActivity.profileUpdatedAt` SHALL be set when a signed-in member of the team (any team role) edits the team through the app: `PUT v1/teams/:uid`, `PATCH v1/teams/:uid/profile-update`, the team asks route, a deal submission for the team, and an IRL guest add or edit that carries the team. Background jobs, the back office, MCP tools, an admin editing another member's profile and a directory admin editing a team they are not a member of SHALL NOT set them.

#### Scenario: Member updated last month

- **GIVEN** a Job Aspirant's `profileUpdatedAt` is 30 days ago
- **WHEN** J3 is sent to them
- **THEN** it is skipped with reason `profile-updated`

#### Scenario: F1 after a team update

- **GIVEN** a team lead's team has `profileUpdatedAt` yesterday
- **WHEN** F1 is sent for that team
- **THEN** it is sent (the cap, the came-back check and the opt-out still apply)

#### Scenario: An admin edit of someone else's team is not a team update

- **GIVEN** a directory admin who is not a member of a team
- **WHEN** the admin edits that team with `PUT v1/teams/:uid`
- **THEN** the team's `profileUpdatedAt` does not change

#### Scenario: Enrichment is not an update

- **WHEN** member enrichment rewrites a member's bio
- **THEN** `profileUpdatedAt` does not change

### Requirement: A sent activation email is tracked

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `outsideNetworkCount` (the part of `viewerCount` that was not signed in, LAB-3556), `investorCount`, `missing`; for J3, `kind: new-roles`: `roleCount`, the count of all new matching roles, `shownCount`, the role cards in the email, and `locationFilterApplied`, whether the J3 location filter was on; for M1, `kind: member-viewers`: `viewerCount`, `investorCount`, `missing`). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

#### Scenario: F1 sent

- **WHEN** F1 is sent to a team lead about Acme with 5 viewers, 1 investor and missing focus areas
- **THEN** PostHog gets `activation-email-sent` with `kind: team-viewers`, Acme's uid, `viewerCount: 5`, `outsideNetworkCount: 0`, `investorCount: 1` and `missing: ["focusAreas"]`

#### Scenario: J3 sent

- **WHEN** J3 is sent to a Job Aspirant with 5 new matching roles
- **THEN** PostHog gets `activation-email-sent` with `kind: new-roles`, `teamUid: null`, `roleCount: 5`, `shownCount: 3` and `locationFilterApplied`

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** F1 runs
- **THEN** no `activation-email-sent` event is tracked

## REMOVED Requirements

### Requirement: F1 and M1 copy LabOS

**Reason**: It named F2, F3, F4 and T2, which are not sent.
**Migration**: "LabOS gets a copy of F1 and M1 only" has the rule as it was before them, unchanged for F1, M1 and J3.

### Requirement: Seven days between activation emails, and a repeat window per email

**Reason**: It named F2, F3, F4 and T2, which are not sent.
**Migration**: "Seven-day gap between activation emails, and a repeat window per email" has the rule as it was before them, unchanged for F1, M1 and J3.

### Requirement: F4 Set up Office Hours

**Reason**: F4 is not sent as its own email (LAB-3561). It never went out.
**Migration**: The checks move to "Set up Office Hours rule (F4)" and the requirements after it. The combined email (LAB-3606) uses them.

### Requirement: F3 Add events you're going to, who gets it

**Reason**: F3 is not sent as its own email (LAB-3561). It never went out.
**Migration**: The checks move to "Add events rule (F3)" and the requirements after it. The combined email (LAB-3606) uses them.

### Requirement: F3 Add events you're going to, the email

**Reason**: F3 is not sent as its own email (LAB-3561). It never went out.
**Migration**: The checks move to "Add events rule (F3)" and the requirements after it. The combined email (LAB-3606) uses them.

### Requirement: F3 Add events you're going to, schedule and on-demand run

**Reason**: F3 is not sent as its own email (LAB-3561). It never went out.
**Migration**: The checks move to "Add events rule (F3)" and the requirements after it. The combined email (LAB-3606) uses them.

### Requirement: F2 Add a deal

**Reason**: F2 is not sent as its own email (LAB-3561). It never went out.
**Migration**: The checks move to "Add a deal rule (F2)" and the requirement after it. The combined email (LAB-3606) uses them.

### Requirement: T2 Viewed a member

**Reason**: T2 is dropped for now (LAB-3561). It never went out.
**Migration**: None. The code of LAB-3600 stays in the git history.
