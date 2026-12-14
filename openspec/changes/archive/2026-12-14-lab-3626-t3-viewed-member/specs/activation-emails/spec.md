## ADDED Requirements

### Requirement: T3 Viewed a member

T3 (LAB-3626; built as T2 in LAB-3600 and removed in LAB-3605, renamed because T2 is now "Viewed a team") SHALL go, through `ActivationEmailService.send` with kind `viewed-member`, `aboutMemberUid` the viewed member, `profilePrompt: false`, no team and `notSeenSince: null`, to a member (the viewer) who opened another member from a team page 30 to 36 UTC dates before the run (`T3_MIN_VIEW_AGE_DAYS`, `T3_MAX_VIEW_AGE_DAYS`) and has no later view of them, no Office Hours request and no intro request to them since.

Profile views do not record where they came from, so "from a team page" SHALL be inferred: on the same UTC day the viewer opened the page (`TeamPageViewDay`) of a team that is not `INACTIVE` and not `L0` (hidden from the public) and the profile (`MemberProfileViewDay`) of a current member of that team, a role with no end date or one in the future. The window is 7 UTC dates wide, so with the weekly run each view date falls into one run. With several such days in the window the last one SHALL count. With several teams on that day the email SHALL name the viewed member's main team, else the team the viewer opened last.

The viewer and the viewed member SHALL pass these checks, in this order: the viewer exists and is not deleted (else `unknown-member`); is not `Rejected` (access level) or `REJECTED` (approval) (else `rejected`); is approved, `APPROVED` or `VERIFIED` (else `not-approved`); has such a view (else `no-view`, only for members given to the service route); the viewed member is not deleted, not rejected and shown in the directory (else `viewed-member-hidden`); the two share no team where both have a current role (else `same-team`); the viewer has no view of that member on a later UTC day (else `viewed-again`); the viewer made no Office Hours request to that member since 00:00 UTC of the view's day, a `TimeRequest`, or a `MemberInteraction` of type `SCHEDULE_MEETING` or `BROKEN_OH_BOOKING_ATTEMPT` (else `requested-office-hours`); the viewer made no intro request for that member since then, an `IntroRequest` of type `MEMBER` (else `requested-intro`); no T3 about that member went to the viewer before (else `already-sent`). A viewer SHALL get at most one T3 per run, about the member they viewed last; the others are `not-picked`.

T3 is about a view of one week, so a T3 that the 7-day gap skips SHALL NOT be sent by a later run.

The viewed member SHALL NOT be told: no email, copy or notification goes to them.

The subject SHALL be "Still want to connect with {name}?". The body SHALL have, in order: "Hi {viewer's first name}," ("Hi there," without a name); "Last month you opened {name}'s profile from the {team} team page."; a card with the member's photo or initials, name, "{role} · {team}" and "{city}, {country}"; one button and no other link; then "Cheers," / "The LabOS Team" and the shared activation footer. Unknown parts SHALL be left out. The button SHALL open the viewed member's profile `/members/<uid>` with `utm_source=activation_email&utm_medium=email&utm_campaign=t3`.

When the viewed member has Office Hours (`officeHours` is not blank) and the viewer can book them (the effective `oh.demand.read` permission, without which the profile shows no "Schedule Meeting"), the button SHALL be "Book office hours", the preheader "{first name} holds office hours. Book a slot from the profile.", the body SHALL add "{first name} holds office hours, so you can book time directly.", and the card SHALL add "Holds office hours" before the place. Otherwise the button SHALL be "View {first name}'s profile", the preheader "You opened {first name}'s profile last month.", and the email SHALL NOT mention Office Hours. A failed permission lookup SHALL count as no.

T3 SHALL run from a cron (`ACTIVATION_T3_CRON`, default Friday 09:00 UTC, the last activation email of the week) only when `ACTIVATION_T3_ENABLED` is `true`, for every viewer, or only the viewers in `ACTIVATION_T3_MEMBER_UIDS` (comma list) when it is set. The run SHALL log how many views it checked, how many are eligible, the count of each other status, and the count of each send result. `POST v1/service/activation-emails/viewed-member/run` (service auth) SHALL run T3 for 1 to 20 given viewers, or for the cron's selection without `memberUids`, ignoring `ACTIVATION_T3_ENABLED` and keeping every T3 check and send rule. It SHALL report each viewer and viewed member with the status, the team, the day, the button and the recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each known pair, whatever the status. A bad body, or one with an unknown key, SHALL get 400.

#### Scenario: Viewed a member with Office Hours

- **GIVEN** an approved member with `oh.demand.read` who opened Lattice Compute's page and, the same UTC day, the profile of its current member Maya, who has Office Hours, 32 UTC dates ago, and did nothing about Maya since
- **WHEN** T3 runs
- **THEN** they get "Still want to connect with Maya Okonkwo?" with the one button "Book office hours", and Maya gets nothing

#### Scenario: No Office Hours, or the viewer cannot book

- **GIVEN** the same view, and Maya has no Office Hours, or the viewer does not hold `oh.demand.read`
- **WHEN** T3 runs
- **THEN** the button is "View Maya's profile" and the email does not mention Office Hours

#### Scenario: Team page on another day

- **GIVEN** a member who opened Maya's profile 32 UTC dates ago and her team's page the day after
- **WHEN** T3 runs
- **THEN** they get no T3

#### Scenario: Outside the window

- **GIVEN** a qualifying view 29 or 37 UTC dates ago
- **WHEN** T3 runs
- **THEN** no T3 is sent about it

#### Scenario: Came back to the member

- **GIVEN** a qualifying view, and the viewer opened Maya's profile again 10 days later, from anywhere
- **WHEN** T3 runs
- **THEN** no email is sent (`viewed-again`)

#### Scenario: Asked for Office Hours

- **GIVEN** a qualifying view, and the viewer booked Maya's Office Hours, tried a broken booking link or sent a time request on that day or later
- **WHEN** T3 runs
- **THEN** no email is sent (`requested-office-hours`)

#### Scenario: Asked for an intro

- **GIVEN** a qualifying view, and the viewer requested an intro to Maya on that day or later
- **WHEN** T3 runs
- **THEN** no email is sent (`requested-intro`); an intro request to Maya's team, or one before that day, does not count

#### Scenario: L0 team

- **GIVEN** a view of Maya on the day the viewer opened the page of her only team, which is `L0` now
- **WHEN** T3 runs
- **THEN** they get no T3 about her

#### Scenario: Teammates

- **GIVEN** a qualifying view between two members who both have a current role on one team, the viewed team or another
- **WHEN** T3 runs
- **THEN** no email is sent (`same-team`)

#### Scenario: Two members in one week

- **GIVEN** a viewer with qualifying views of two members
- **WHEN** T3 runs
- **THEN** they get one T3, about the member they viewed last, and the other is `not-picked`

#### Scenario: Another activation email within 7 days

- **GIVEN** a qualifying viewer who got M1 on Wednesday
- **WHEN** T3 runs on Friday
- **THEN** they are skipped with reason `cap`

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** T3 runs
- **THEN** each viewer who would get it is logged, with the total, and nothing is sent or recorded

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_T3_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no view is read and no email is sent

## MODIFIED Requirements

### Requirement: LabOS gets a copy of F1, M1 and "Update your team" only

A real send of F1 (`team-viewers`), M1 (`member-viewers`) or "Update your team" (`team-update`, LAB-3606) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3 and T3 SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, no email SHALL have a BCC.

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
- **WHEN** J3 or T3 is sent
- **THEN** the email has no BCC

#### Scenario: Update your team

- **GIVEN** `LABOS_EMAIL` is `labos@example.com`
- **WHEN** "Update your team" is sent to a lead whose email is not that address
- **THEN** the email BCCs `labos@example.com`

### Requirement: Seven-day gap between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, J3, M1, "Update your team", T3 and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); "Update your team" (LAB-3606) for the same member, whatever the team, only when none went out on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`); J3 (`J3_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it; T3 (LAB-3626) about the same viewed member to the same member never again (a T3 about another member SHALL NOT be blocked by it, only by the gap; a T3 with no viewed member is blocked by any earlier T3). There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, T3 Friday, 09:00 UTC). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, optional `aboutMemberUid` (the viewed member of a T3), `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted.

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

#### Scenario: T3 about the same member

- **GIVEN** a member got T3 about Maya 400 days ago
- **WHEN** T3 about Maya is sent for that member
- **THEN** it is skipped with reason `cap`; T3 about Sam, or T3 about Maya to another member, is sent

### Requirement: A sent activation email is tracked

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `outsideNetworkCount` (the part of `viewerCount` that was not signed in, LAB-3556), `investorCount`, `missing`; for J3, `kind: new-roles`: `roleCount`, the count of all new matching roles, `shownCount`, the role cards in the email, and `locationFilterApplied`, whether the J3 location filter was on; for M1, `kind: member-viewers`: `viewerCount`, `investorCount`, `missing`; for T3, `kind: viewed-member`: `viewedMemberUid` and `action`, `book-office-hours` or `view-profile`). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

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
