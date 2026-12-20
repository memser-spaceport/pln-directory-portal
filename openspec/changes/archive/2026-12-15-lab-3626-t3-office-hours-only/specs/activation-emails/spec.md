## MODIFIED Requirements

### Requirement: A sent activation email is tracked

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `outsideNetworkCount` (the part of `viewerCount` that was not signed in, LAB-3556), `investorCount`, `missing`; for J3, `kind: new-roles`: `roleCount`, the count of all new matching roles, `shownCount`, the role cards in the email, and `locationFilterApplied`, whether the J3 location filter was on; for M1, `kind: member-viewers`: `viewerCount`, `investorCount`, `missing`; for T3, `kind: viewed-member`: `viewedMemberUid` and `action`, always `book-office-hours`). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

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

### Requirement: T3 Viewed a member

T3 (LAB-3626; built as T2 in LAB-3600 and removed in LAB-3605, renamed because T2 is now "Viewed a team") SHALL go, through `ActivationEmailService.send` with kind `viewed-member`, `aboutMemberUid` the viewed member, `profilePrompt: false`, no team and `notSeenSince: null`, to a member (the viewer) who opened another member from a team page 30 to 36 UTC dates before the run (`T3_MIN_VIEW_AGE_DAYS`, `T3_MAX_VIEW_AGE_DAYS`) and has no later view of them, no Office Hours request and no intro request to them since.

Profile views do not record where they came from, so "from a team page" SHALL be inferred: on the same UTC day the viewer opened the page (`TeamPageViewDay`) of a team that is not `INACTIVE` and not `L0` (hidden from the public) and the profile (`MemberProfileViewDay`) of a current member of that team, a role with no end date or one in the future. The window is 7 UTC dates wide, so with the weekly run each view date falls into one run. With several such days in the window the last one SHALL count. With several teams on that day the email SHALL name the viewed member's main team, else the team the viewer opened last.

The viewer and the viewed member SHALL pass these checks, in this order: the viewer exists and is not deleted (else `unknown-member`); is not `Rejected` (access level) or `REJECTED` (approval) (else `rejected`); is approved, `APPROVED` or `VERIFIED` (else `not-approved`); has such a view (else `no-view`, only for members given to the service route); the viewed member is not deleted, not rejected and shown in the directory (else `viewed-member-hidden`); the two share no team where both have a current role (else `same-team`); the viewer has no view of that member on a later UTC day (else `viewed-again`); the viewer made no Office Hours request to that member since 00:00 UTC of the view's day, a `TimeRequest`, or a `MemberInteraction` of type `SCHEDULE_MEETING` or `BROKEN_OH_BOOKING_ATTEMPT` (else `requested-office-hours`); the viewer made no intro request for that member since then, an `IntroRequest` of type `MEMBER` (else `requested-intro`); no T3 about that member went to the viewer before (else `already-sent`); the viewed member has Office Hours, `officeHours` is not blank (else `no-office-hours`); the viewer can book them, the effective `oh.demand.read` permission, without which the profile shows no "Schedule Meeting" (else `cannot-book`; a failed lookup SHALL count as no and be logged, and the permission SHALL be looked up at most once per viewer and run). A viewer SHALL get at most one T3 per run, about the member they viewed last among those that pass every check above; the others are `not-picked`.

T3 is about a view of one week, so a T3 that the 7-day gap skips SHALL NOT be sent by a later run.

The viewed member SHALL NOT be told: no email, copy or notification goes to them.

The subject SHALL be "Still want to connect with {name}?" and the preheader "{first name} holds office hours. Book a slot from the profile.". The body SHALL have, in order: "Hi {viewer's first name}," ("Hi there," without a name); "Last month you opened {name}'s profile from the {team} team page. {first name} holds office hours, so you can book time directly."; a card with the member's photo or initials, name, "{role} · {team}" and "Holds office hours · {city}, {country}"; the one button "Book office hours" and no other link; then "Cheers," / "The LabOS Team" and the shared activation footer. Unknown parts SHALL be left out. The button SHALL open the viewed member's profile `/members/<uid>` with `utm_source=activation_email&utm_medium=email&utm_campaign=t3`.

There SHALL be no T3 without bookable Office Hours (LAB-3626 decision, 2026-12-15): no version of the email offers the profile instead.

T3 SHALL run from a cron (`ACTIVATION_T3_CRON`, default Friday 09:00 UTC, the last activation email of the week) only when `ACTIVATION_T3_ENABLED` is `true`, for every viewer, or only the viewers in `ACTIVATION_T3_MEMBER_UIDS` (comma list) when it is set. The run SHALL log how many views it checked, how many are eligible, the count of each other status, and the count of each send result. `POST v1/service/activation-emails/viewed-member/run` (service auth) SHALL run T3 for 1 to 20 given viewers (`memberUids` is required, LAB-3624: only the cron runs every viewer), ignoring `ACTIVATION_T3_ENABLED` and keeping every T3 check and send rule. It SHALL report each viewer and viewed member with the status, the team, the day, the button and the recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each known pair whose viewed member has Office Hours that the viewer can book, whatever the status; other pairs (among them `no-office-hours` and `cannot-book`) SHALL have no email, no button and a null recipient. A bad body, one with an unknown key, or one with no `memberUids` SHALL get 400.

#### Scenario: Viewed a member with Office Hours

- **GIVEN** an approved member with `oh.demand.read` who opened Lattice Compute's page and, the same UTC day, the profile of its current member Maya, who has Office Hours, 32 UTC dates ago, and did nothing about Maya since
- **WHEN** T3 runs
- **THEN** they get "Still want to connect with Maya Okonkwo?" with the one button "Book office hours", and Maya gets nothing

#### Scenario: No Office Hours, or the viewer cannot book

- **GIVEN** the same view, and Maya has no Office Hours, or the viewer does not hold `oh.demand.read`
- **WHEN** T3 runs
- **THEN** no T3 about Maya is sent (`no-office-hours` or `cannot-book`)

#### Scenario: The last member viewed has no Office Hours

- **GIVEN** a viewer with qualifying views of Maya, who has no Office Hours, and, earlier in the window, Sam, who has
- **WHEN** T3 runs
- **THEN** they get one T3, about Sam; Maya is `no-office-hours`

#### Scenario: No member viewed has Office Hours

- **GIVEN** a viewer whose qualifying views are all of members without Office Hours
- **WHEN** T3 runs
- **THEN** every view is `no-office-hours` and nothing is sent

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
- **THEN** they get one T3, about the member they viewed last (both have Office Hours the viewer can book), and the other is `not-picked`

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

#### Scenario: No member list

- **WHEN** the route gets no body, `{}` or `{ "renderOnly": true }`
- **THEN** it answers 400 and runs nothing
