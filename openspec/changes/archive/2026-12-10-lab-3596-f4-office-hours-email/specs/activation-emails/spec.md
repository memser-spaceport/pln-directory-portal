## ADDED Requirements

### Requirement: F4 Set up Office Hours

F4 (LAB-3596) SHALL go, through `ActivationEmailService.send` with kind `office-hours`, `profilePrompt: false`, no team and `notSeenSince: null`, to a member who passes these checks, in this order: the member exists and is not deleted (else `unknown-member`); is not `Rejected` (access level) or `REJECTED` (approval) (else `rejected`); is a current lead of a live team by the F1 rule, a lead role with no end date or one in the future on a team that is not `INACTIVE` (else `not-team-lead`); has no Office Hours, `officeHours` null or blank (else `has-office-hours`); has at least 2 (`F4_MIN_VIEWERS`) different viewers (else `too-few-viewers`); and can set up Office Hours on their own profile: they hold the effective `oh.supply.write` permission (access-control-v2: policies and direct grants) or are a directory admin (else `no-office-hours-access`, also when that lookup fails). The viewers SHALL be the signed-in viewers M1 uses (`member-viewers` MV-1: `MemberProfileViewDay` rows of the last 30 UTC days, without the member's own views and without deleted or rejected viewers). Visitors who were not signed in SHALL NOT count, neither toward the minimum nor in the email. A member SHALL get at most one F4 per run, also when they lead several teams.

The subject SHALL be "Let members book 30 minutes with you" and the preheader "{N} members viewed your profile this month.", where N is the number of viewers. The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "{N} members viewed your profile this month. Set up Office Hours so they can book a slot with you."; a card with two steps, each with an empty circle: "Add your calendar link" with "Calendly, Cal.com or Google Calendar" under it, and "Members book from your profile" (the Figma step "Pick a slot length" is left out: LabOS has no such setting); the one button "Set up Office Hours" to the member's own profile `/members/<uid>`, which has the Office Hours section; then the shared activation footer. The link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=f4`. The email SHALL name no viewer.

F4 SHALL run from a cron (`ACTIVATION_F4_CRON`, default Thursday 09:00 UTC) only when `ACTIVATION_F4_ENABLED` is `true`, for every member, or only the members in `ACTIVATION_F4_MEMBER_UIDS` (comma list) when it is set. The run SHALL log how many members have enough viewers, how many are eligible, the count of each other status, and the count of each send result. `POST v1/service/activation-emails/office-hours/run` (service auth) SHALL run F4 for 1 to 20 given members, or for the cron's selection without `memberUids`, ignoring `ACTIVATION_F4_ENABLED` and keeping every F4 check and send rule. It SHALL report each member's status, viewer count and recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each known member, whatever the status, with a real stop token for that member. A bad body, or one with an unknown key, SHALL get 400.

#### Scenario: Team lead with 2 viewers

- **GIVEN** a team lead with no Office Hours whose profile 2 different signed-in members viewed in the last 30 days
- **WHEN** F4 runs
- **THEN** they get "Let members book 30 minutes with you"

#### Scenario: One viewer

- **GIVEN** a team lead with no Office Hours whose profile 1 signed-in member viewed on two days, and 5 visitors who were not signed in
- **WHEN** F4 runs
- **THEN** no email is sent (`too-few-viewers`)

#### Scenario: Has Office Hours

- **GIVEN** a team lead with an Office Hours link and 5 viewers
- **WHEN** F4 runs
- **THEN** no email is sent (`has-office-hours`)

#### Scenario: Not a team lead

- **GIVEN** a member with no Office Hours and 5 viewers who leads no team, whose lead role has ended, or whose only team is `INACTIVE`
- **WHEN** F4 runs
- **THEN** no email is sent (`not-team-lead`)

#### Scenario: Cannot set up Office Hours

- **GIVEN** a team lead with no Office Hours and 2 viewers, without `oh.supply.write`, who is not a directory admin
- **WHEN** F4 runs
- **THEN** no email is sent (`no-office-hours-access`), and the run log counts them

#### Scenario: Directory admin without the permission

- **GIVEN** a directory admin who leads a team, has no Office Hours and 2 viewers, and does not hold `oh.supply.write`
- **WHEN** F4 runs
- **THEN** they get F4

#### Scenario: A recent profile update does not block F4

- **GIVEN** a team lead with no Office Hours and 2 viewers who edited their bio 60 days ago
- **WHEN** F4 runs
- **THEN** they get F4

#### Scenario: Misspelled key in the service route

- **WHEN** the service route gets `{ "memberUid": ["..."] }`
- **THEN** it answers 400 and runs nothing

#### Scenario: F4 within 30 days

- **GIVEN** a team lead who got F4 29 UTC dates ago and still qualifies
- **WHEN** F4 runs
- **THEN** they are skipped with reason `cap`, and can get F4 from the next UTC date on

#### Scenario: Another activation email within 7 days

- **GIVEN** a qualifying team lead who got M1 yesterday
- **WHEN** F4 runs
- **THEN** they are skipped with reason `cap`

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** F4 runs
- **THEN** each member who would get it is logged, with the total, and nothing is sent or recorded

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_F4_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no member is read and no email is sent

## MODIFIED Requirements

### Requirement: F1 and M1 copy LabOS

A real send of F1 (`team-viewers`) or M1 (`member-viewers`) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3 and F4 (`office-hours`) SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, F1 and M1 SHALL have no BCC.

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

#### Scenario: F4

- **GIVEN** `LABOS_EMAIL` is set
- **WHEN** F4 is sent
- **THEN** the email has no BCC

### Requirement: 90-day pause after a profile update

For a profile-prompt email (`profilePrompt: true`, today J3 and M1), a member whose `profileUpdatedAt` is within 90 days SHALL be skipped with reason `profile-updated`. For a profile-prompt email about a team (`teamUid` given), the team's `profileUpdatedAt` within 90 days SHALL also skip it. F1 (LAB-3534) and F4 (LAB-3596) are not profile-prompt emails: a recent update of the lead's profile or of the team profile SHALL NOT skip them. `MemberActivity.profileUpdatedAt` SHALL be set when the signed-in member edits their own profile through the app: `PUT v1/member/:uid`, `PATCH v1/members/:uid`, `PATCH members/:uid/self-role`, `DELETE members/:uid/image`, `PUT members/:uid/investor-profile`, the `v1/member-experiences` create, update and delete routes, and `POST members/:uid/cv-imports/apply`. `TeamActivity.profileUpdatedAt` SHALL be set when a signed-in member of the team (any team role) edits the team through the app: `PUT v1/teams/:uid`, `PATCH v1/teams/:uid/profile-update`, the team asks route, a deal submission for the team, and an IRL guest add or edit that carries the team. Background jobs, the back office, MCP tools, an admin editing another member's profile and a directory admin editing a team they are not a member of SHALL NOT set them.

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

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `outsideNetworkCount` (the part of `viewerCount` that was not signed in, LAB-3556), `investorCount`, `missing`; for J3, `kind: new-roles`: `roleCount`, the count of all new matching roles, `shownCount`, the role cards in the email, and `locationFilterApplied`, whether the J3 location filter was on; for M1, `kind: member-viewers`: `viewerCount`, `investorCount`, `missing`; for F4, `kind: office-hours`: `viewerCount`). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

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

### Requirement: Seven days between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, J3, M1, F4 and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); J3 (`J3_REPEAT_DAYS`), F4 (`F4_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, F4 Thursday, 09:00 UTC). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted. An F1 send SHALL BCC `LABOS_EMAIL` when that value is set and it is not the recipient address; no other kind is copied.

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
