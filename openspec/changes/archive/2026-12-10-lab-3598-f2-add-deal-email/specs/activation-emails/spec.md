## ADDED Requirements

### Requirement: F2 Add a deal

F2 (LAB-3598) SHALL go, through `ActivationEmailService.send` with kind `add-deal`, the team's uid, `profilePrompt: false` and `notSeenSince: null`, to every current lead (the F1 lead rule) of a team that passes these checks, in this order: the team exists and is not `INACTIVE` (else `unknown-team`); its access level is not `L0` (else `not-network-team`); it maintains at least one project that is not deleted (else `no-product`); it has no listed deal (else `deal-listed`); it has no submission waiting for review (else `deal-submitted`); and it has a current lead (else `no-leads`). A listed deal is a `Deal` in `DRAFT` or `ACTIVE` with the team as vendor, or an `APPROVED` `DealSubmission` with the team as author; a `DEACTIVATED` deal does not count. A submission waiting for review is an `OPEN` `DealSubmission` with the team as author or as vendor. A `DRAFT` or `ACTIVE` deal, or an `OPEN` submission, that is linked to no vendor team (`vendorTeamUid` null) SHALL count for the team whose name equals its `vendorName`, both trimmed and without letter case. A lead who already got F2 about that team SHALL be skipped with reason `cap`. A lead of several such teams SHALL get at most one F2 per run, about the first team by name that they did not get F2 about; the other teams are reported as `not-sent` with reason `other-team`.

The subject SHALL be "Put {team} in front of the PL network" and the preheader "List a deal, like 10% off for network teams.". The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "The Deals page is now open to network teams. If {team} has a product other teams could use, list a deal there, for example 10% off for network teams."; the caption "How {team}’s deal would look on the Deals page"; an example card with the team's initials, "10% off for network teams" and "{team} · {short description}. First 12 months." (the description is left out when blank and cut at a whole word after 100 characters); a card "Start from a common offer" with "10% off", "3 months free" and "Free onboarding call"; the button "Submit a deal" and the link "See the Deals page"; then the shared activation footer. Both links SHALL open `/deals` with `utm_source=activation_email&utm_medium=email&utm_campaign=f2`. The example card SHALL have no "Network deal" label, because a card on the Deals page has none.

F2 SHALL have no cron. `POST v1/service/activation-emails/add-deal/run` (service auth) SHALL run it for 1 to 20 given teams (`teamUids`) or, with `allTeams: true`, for every live team with a product. It SHALL report each team's status and each lead's result. The run SHALL log each lead's result with the member and team uids as it happens, so it survives a run that outlives the request, and at the end the count of each. While `ACTIVATION_F2_ENABLED` is not `true`, the run SHALL send and record nothing, answer with mode `disabled`, and still run the read-only send checks (the once-ever rule, an email address, the opt-out, the 7-day gap): a lead who would get F2 is `not-sent` with reason `disabled`, any other is `skipped` with the reason a send would give. With `renderOnly: true` it SHALL send and record nothing, also while F2 is off, and return the rendered email of each given known team, whatever the status, or of each team that qualifies with `allTeams`, with a real stop token for the lead it is written to. A bad body, one with an unknown key, one with both `teamUids` and `allTeams`, or one with neither (also an empty body, which is how one the server does not parse arrives) SHALL get 400.

#### Scenario: Team with a product and no deal

- **GIVEN** F2 is on, and an `L1` team that maintains a project and has no deal, no submission and 2 current leads
- **WHEN** F2 runs
- **THEN** both leads get "Put {team} in front of the PL network"

#### Scenario: Team with a deal

- **GIVEN** a team with a product and a deal in `DRAFT` or `ACTIVE`
- **WHEN** F2 runs
- **THEN** no email is sent about it (`deal-listed`); with only a `DEACTIVATED` deal it is sent

#### Scenario: Submission waiting for review

- **GIVEN** a team with a product and an `OPEN` deal submission
- **WHEN** F2 runs
- **THEN** no email is sent about it (`deal-submitted`); with only a `REJECTED` submission it is sent

#### Scenario: Deal linked to no team

- **GIVEN** a team "Acme" with a product, and an `ACTIVE` deal with the vendor name " acme" and no vendor team
- **WHEN** F2 runs
- **THEN** no email is sent about Acme (`deal-listed`); an `OPEN` submission with only that vendor name gives `deal-submitted`

#### Scenario: Approved submission

- **GIVEN** a team with a product whose own submission is `APPROVED`
- **WHEN** F2 runs
- **THEN** no email is sent about it (`deal-listed`)

#### Scenario: Not a network team, or no product

- **GIVEN** an `L0` team with a product, and an `L1` team whose only project is deleted
- **WHEN** F2 runs for both
- **THEN** no email is sent (`not-network-team`, `no-product`)

#### Scenario: Lead of two teams

- **GIVEN** a member who leads Acme and Beta, and both qualify
- **WHEN** F2 runs, and runs again 7 UTC dates later
- **THEN** they get F2 about Acme in the first run and about Beta in the second, and no F2 about either team after that

#### Scenario: F2 is off

- **GIVEN** `ACTIVATION_F2_ENABLED` is unset
- **WHEN** the route is called with `{ "allTeams": true }`
- **THEN** nothing is sent or recorded, and the response lists who would get F2, with opted-out leads and leads inside the 7-day gap as `skipped`

#### Scenario: Misspelled body

- **WHEN** the route is called with `{ "teamUid": ["acme"] }`
- **THEN** it answers 400 and does not run for every team

#### Scenario: Empty body

- **WHEN** the route is called with no body, `{}` or only `renderOnly`
- **THEN** it answers 400 and runs for no team

## MODIFIED Requirements

### Requirement: Seven days between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, F2, J3, M1, F4 and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); J3 (`J3_REPEAT_DAYS`), F4 (`F4_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. F2 (LAB-3598) for the same member and the same team only once, ever, with no window. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, F4 Thursday, 09:00 UTC; F2 has no cron). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted. An F1 send SHALL BCC `LABOS_EMAIL` when that value is set and it is not the recipient address; no other kind is copied.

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

#### Scenario: F2 about the same team years later

- **GIVEN** a member got F2 about Acme 2000 days ago
- **WHEN** F2 is sent to them about Acme, and then about another team
- **THEN** the first is skipped with reason `cap`, and the second is sent

### Requirement: 90-day pause after a profile update

For a profile-prompt email (`profilePrompt: true`, today J3 and M1), a member whose `profileUpdatedAt` is within 90 days SHALL be skipped with reason `profile-updated`. For a profile-prompt email about a team (`teamUid` given), the team's `profileUpdatedAt` within 90 days SHALL also skip it. F1 (LAB-3534), F2 (LAB-3598) and F4 (LAB-3596) are not profile-prompt emails: a recent update of the lead's profile or of the team profile SHALL NOT skip them. `MemberActivity.profileUpdatedAt` SHALL be set when the signed-in member edits their own profile through the app: `PUT v1/member/:uid`, `PATCH v1/members/:uid`, `PATCH members/:uid/self-role`, `DELETE members/:uid/image`, `PUT members/:uid/investor-profile`, the `v1/member-experiences` create, update and delete routes, and `POST members/:uid/cv-imports/apply`. `TeamActivity.profileUpdatedAt` SHALL be set when a signed-in member of the team (any team role) edits the team through the app: `PUT v1/teams/:uid`, `PATCH v1/teams/:uid/profile-update`, the team asks route, a deal submission for the team, and an IRL guest add or edit that carries the team. Background jobs, the back office, MCP tools, an admin editing another member's profile and a directory admin editing a team they are not a member of SHALL NOT set them.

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

### Requirement: F1 and M1 copy LabOS

A real send of F1 (`team-viewers`) or M1 (`member-viewers`) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3, F2 (`add-deal`) and F4 (`office-hours`) SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, F1 and M1 SHALL have no BCC.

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

#### Scenario: F2

- **GIVEN** `LABOS_EMAIL` is set
- **WHEN** F2 is sent
- **THEN** the email has no BCC

### Requirement: A sent activation email is tracked

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `outsideNetworkCount` (the part of `viewerCount` that was not signed in, LAB-3556), `investorCount`, `missing`; for J3, `kind: new-roles`: `roleCount`, the count of all new matching roles, `shownCount`, the role cards in the email, and `locationFilterApplied`, whether the J3 location filter was on; for M1, `kind: member-viewers`: `viewerCount`, `investorCount`, `missing`; for F4, `kind: office-hours`: `viewerCount`; F2, `kind: add-deal`, has none). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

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
