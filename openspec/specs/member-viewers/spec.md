# member-viewers Specification

## Purpose

M1 "Who viewed your profile" (LAB-3547): which members count as viewers of a member profile, the viewers page API for that member only, and the M1 activation email built on the same viewers. It reads the views that `member-profile-views` (LAB-3546) stores. It is the member version of F1 (`team-viewers`).

## Requirements

### Requirement: MV-1. Who counts as a viewer of a member profile

A viewer of a member profile SHALL be a member with at least one `MemberProfileViewDay` row for the profile in the last 30 UTC days, today included (`MEMBER_VIEWERS_WINDOW_DAYS`). The profile member SHALL exist and not be deleted. The viewer SHALL be excluded when they are the profile member, are deleted, have access level `Rejected` or have a `REJECTED` approval. There SHALL be no other exclusion (R7): directory admins, directory-hidden members and PL Infra members SHALL count. A viewer SHALL count once; their `views` SHALL be the sum of the rows' views and their `lastViewedAt` the latest one. Visitors who were not signed in (LAB-3554, `MemberProfileAnonViewDay`) SHALL also count (LAB-3555): distinct `visitorHash` values with a row for the profile in the same window, on a live profile, aggregated into one `outsideNetwork` count with the latest `lastViewedAt`. They have no name or role, so they are never a row of `viewers`. The viewers page and the M1 email (the count, the role mix, the investor count) SHALL use the same viewer set, and `total` SHALL be the signed-in viewers plus `outsideNetwork.count`.

#### Scenario: A repeat viewer counts once

- **GIVEN** a member viewed Alex's profile on two days in the last 30 days, 2 and 1 views
- **WHEN** Alex's viewers are read
- **THEN** the member is one viewer with `views = 3` and the latest `lastViewedAt`

#### Scenario: Excluded viewers

- **GIVEN** views of Alex's profile by Alex, a deleted member, a `Rejected` member and a member whose approval is `REJECTED`
- **WHEN** Alex's viewers are read
- **THEN** none of them is a viewer

#### Scenario: Outside the window

- **GIVEN** a member whose only view of Alex's profile is 30 UTC days before today
- **WHEN** Alex's viewers are read
- **THEN** the member is not a viewer

### Requirement: MV-2. Role mix and missing fields

Each viewer SHALL get one role category, and the role mix and its label SHALL be built, with the F1 rules (`team-viewers` TV-2, the same functions), except that viewers with no known role SHALL be worded "1 member" / "3 members" in the label, not "1 other" (F1 keeps "other"). Every row of `viewers` is a signed-in member. Visitors who were not signed in SHALL add the part "{V} outside the network" at the end of the label ("1 founder · 1 member · 12 outside the network"; "3 outside the network" when no member viewed), and are not part of `roleMix`. The missing fields SHALL be, in this order and only when empty: `bio` when the bio has no text (null, blank, or only HTML tags and `&nbsp;`); `skills` when the member has no skill; `officeHours` when office hours are null or blank.

#### Scenario: Only the empty fields

- **GIVEN** Alex has a bio, no skill and no office hours
- **WHEN** Alex's missing fields are read
- **THEN** they are `skills`, `officeHours`

### Requirement: MV-3. The viewers page API

`GET v1/members/:uid/viewers` SHALL use the existing `UserTokenValidation` guard and not be cached. It SHALL answer 404 while `MEMBER_VIEWERS_PAGE_ENABLED` is `false` in any letter case (the page is on when the variable is unset), 404 for an unknown or deleted member, and 403 unless the session member is the member `:uid` (directory admins too, unlike F1). Otherwise it SHALL answer 200 with `MemberViewersResponse` (`libs/contracts/src/schema/member-viewers.ts`): `member` (`uid`, `name`), `windowDays: 30`, `total` (distinct viewers, signed-in or not), `outsideNetwork` (`count` and the latest `lastViewedAt`, null when 0), `roleMix`, `roleMixLabel`, `viewers` (the F1 `TeamViewer` shape: `memberUid`, `name`, `imageUrl`, `roleTitle`, `teamName`, `isInvestor`, `views`, `lastViewedAt`; latest view first) and `missing`.

#### Scenario: The member opens their viewers

- **GIVEN** the page flag is on and Alex is signed in
- **WHEN** Alex calls `GET v1/members/<Alex's uid>/viewers`
- **THEN** the response is 200 with Alex's viewers

#### Scenario: Someone else opens the viewers

- **GIVEN** the page flag is on
- **WHEN** another member or a directory admin calls `GET v1/members/<Alex's uid>/viewers`
- **THEN** the response is 403

#### Scenario: Flag off

- **WHEN** `MEMBER_VIEWERS_PAGE_ENABLED` is `false`
- **THEN** the route answers 404

### Requirement: MV-4. Who gets M1

M1 SHALL go, through `ActivationEmailService.send` with kind `member-viewers`, `profilePrompt: true`, no team and `notSeenSince: null`, to an approved member (LAB-3565): a member who is not deleted, not `Rejected` (access level) or `REJECTED` (approval), does not have the `job_aspirant` policy, has a `memberApproval` in state `APPROVED` or `VERIFIED` (`M1_APPROVED_STATES`; a `PENDING` member or a member with no approval row SHALL get status `not-approved`), and has at least 1 signed-in viewer (`M1_MIN_VIEWERS` and `M1_MIN_SIGNED_IN_VIEWERS`). Visitors who were not signed in still count in the email, the page and the report, up to 2 toward a higher minimum (`M1_MAX_VISITORS_TOWARD_MIN`, LAB-3555). They do not qualify a member on their own. A member with only visitors SHALL get status `too-few-viewers`. The shared send rules apply: no M1 within 7 UTC dates of any activation email and within 30 UTC dates of the last M1 (LAB-3566), the opt-out, and the 90-day pause after the member's own profile update; recent LabOS activity SHALL NOT exclude a member (a member who came back to LabOS, even today, SHALL still get it). While `MEMBER_VIEWERS_PAGE_ENABLED` is `false` M1 SHALL send nothing (status `page-off`), because its primary button opens the viewers page. A member SHALL get at most one M1 per run.

#### Scenario: Three viewers

- **GIVEN** Alex's profile has 5 viewers and Alex got no activation email in the last 7 UTC dates and no M1 in the last 30
- **WHEN** M1 runs
- **THEN** Alex gets M1

#### Scenario: One signed-in viewer

- **GIVEN** a profile with 1 signed-in viewer and no visitors
- **WHEN** M1 runs
- **THEN** the member gets M1

#### Scenario: Visitors only

- **GIVEN** a profile whose viewers were all not signed in
- **WHEN** M1 runs
- **THEN** no email is sent (`too-few-viewers`)

#### Scenario: Job Aspirant

- **GIVEN** a Job Aspirant whose profile has 5 viewers
- **WHEN** M1 runs
- **THEN** no email is sent (`job-aspirant`)

#### Scenario: Pending or no approval

- **GIVEN** a member whose profile has 5 viewers and whose approval is `PENDING`, or who has no approval row
- **WHEN** M1 runs
- **THEN** no email is sent (`not-approved`)

#### Scenario: Verified member

- **GIVEN** a member whose approval is `VERIFIED` and whose profile has 5 viewers
- **WHEN** M1 runs
- **THEN** the member gets M1

#### Scenario: Active in LabOS today

- **GIVEN** an approved member with 5 viewers who was last seen in LabOS today
- **WHEN** M1 runs
- **THEN** the member gets M1

#### Scenario: Opted out

- **GIVEN** an approved member with 5 viewers who turned activation emails off
- **WHEN** M1 runs
- **THEN** the member is skipped with reason `opted-out`

#### Scenario: Recent profile update

- **GIVEN** Alex updated their own profile 20 days ago
- **WHEN** M1 runs
- **THEN** Alex is skipped with reason `profile-updated`

#### Scenario: F1 two days ago

- **GIVEN** an approved member with 5 viewers who got F1 two days ago
- **WHEN** M1 runs
- **THEN** the member is skipped with reason `cap`, and can get M1 on the next weekly run

### Requirement: MV-5. The M1 email

M1 SHALL have the subject "{N} people viewed your profile this month" ("1 person" when N is 1) and the preview text "See who they are, and finish your profile.", where N is the number of viewers, signed-in or not. The body SHALL be, top to bottom: "Hi {first name},"; "{N} members viewed your profile this month. Keep it up to date so they can see what you work on."; a card "{N} viewers this month" with the role mix label (N counts visitors who were not signed in); when some viewers were not signed in the sentence names both ("{M} members and {V} visitors outside the network viewed your profile this month.", singular "1 member" and "1 visitor", the members part left out when M is 0); a card "Missing from your profile" with the labels of the empty fields joined by " · " (Bio, Skills, Office hours), left out when no field is empty; the primary button "See who viewed you" to `/members/<uid>/viewers`; one secondary link, chosen per recipient (LAB-3565): for a member with LabOS agent access (`LabosAgentAccessService.isEnabled`: on production the `labos_agent.use` permission, direct or through the `labos_agent_pilot` policy; every live member outside production) the link "Keep your profile up to date with LabOS agent" to `/members/<uid>?agent=profile`, else the link "Keep your profile up to date" to the member's own profile `/members/<uid>`; then the shared sign-off and footer. When the access check fails, the member SHALL get the profile link and the send SHALL go on. A rendered email (`renderOnly`) SHALL use the same rule. Every link SHALL carry the activation UTM parameters and `utm_campaign=m1`. The email SHALL name no viewer. A real M1 send SHALL BCC `LABOS_EMAIL` when that variable is set and it is not the recipient, the same rule as F1.

#### Scenario: Member with agent access

- **GIVEN** Alex has LabOS agent access
- **WHEN** M1 is built for Alex
- **THEN** its secondary link is "Keep your profile up to date with LabOS agent" to `/members/<Alex's uid>?agent=profile`

#### Scenario: Member without agent access

- **GIVEN** Alex has no LabOS agent access, or the access check fails
- **WHEN** M1 is built for Alex
- **THEN** its secondary link is "Keep your profile up to date" to `/members/<Alex's uid>`, with the M1 UTM parameters, and the email has no agent link

#### Scenario: Nothing missing

- **GIVEN** Alex has a bio, a skill and office hours
- **WHEN** M1 is built for Alex
- **THEN** it has no "Missing from your profile" card

### Requirement: MV-6. The M1 cron and service route

M1 SHALL run from a cron (`ACTIVATION_M1_CRON`, default Wednesday 09:00 UTC) only when `ACTIVATION_M1_ENABLED` is `true` in any letter case (SSM may hold `True`), for every member, or only the members in `ACTIVATION_M1_MEMBER_UIDS` (comma list) when it is set. `POST v1/service/activation-emails/member-viewers/run` (service auth) SHALL run M1 for 1 to 20 given members, ignoring `ACTIVATION_M1_ENABLED` and `ACTIVATION_M1_MEMBER_UIDS` and keeping every M1 check and send rule. It SHALL report each member's status (`unknown-member`, `rejected`, `job-aspirant`, `not-approved`, `too-few-viewers`, `page-off` or `ran`, checked in that order), viewer count (with `outsideNetworkCount`, the part of it that was not signed in), investor count, role mix, missing fields and recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each known member, whatever the status, with a real stop token for that member. A bad body SHALL get 400. `ACTIVATION_EMAIL_DRY_RUN` and `IS_EMAIL_ENABLED` still apply.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_M1_ENABLED` is not `true`
- **WHEN** the cron fires
- **THEN** nothing runs
