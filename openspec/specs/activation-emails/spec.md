# activation-emails Specification

## Purpose

TBD - created by archiving change lab-3506-activation-email-rules. Update Purpose after archive.

## Requirements

### Requirement: Activation emails share one send path

Every activation email (LAB-3399: F1, J3 and any later one) SHALL be sent through `ActivationEmailService.send`, which applies the send rules below, renders the shared footer and adds the stop headers (LAB-3506). The service SHALL return `sent`, `skipped` with a reason (`no-email`, `opted-out`, `came-back`, `profile-updated`, `cap`), `failed`, or the dry-run / preview result. With `ACTIVATION_EMAIL_DRY_RUN` on (the default; off only for `false` in any letter case) or `IS_EMAIL_ENABLED` off, nothing SHALL be sent or recorded. A real send without `ACTIVATION_EMAIL_TOKEN_SECRET` SHALL throw before any email goes out.

#### Scenario: Dry run by default

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** an activation email is sent for an eligible member
- **THEN** the email is logged, SES is not called and no send is recorded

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

### Requirement: Skip members who came back or opted out

Right before each send, a member SHALL be skipped with reason `came-back` when the caller gives a `notSeenSince` and `lastSeenAt` is at or after it, and with reason `opted-out` when `NotificationSetting.activationEmailsEnabled` is false. A caller that gives `notSeenSince: null` SHALL get no came-back check. A member without a setting row has activation emails on. `MemberActivity.lastSeenAt` SHALL be set for the signed-in member of any request that a member token guard validated, at most once an hour per member, without delaying or failing the request. Routes under `/mcp` and service-to-service routes SHALL NOT set it.

#### Scenario: Came back yesterday

- **GIVEN** a member was picked as inactive since 30 days ago and visited LabOS yesterday
- **WHEN** the activation email is sent
- **THEN** it is skipped with reason `came-back`

#### Scenario: No came-back check

- **GIVEN** a member who visited LabOS yesterday
- **WHEN** an activation email is sent for them with `notSeenSince: null`
- **THEN** it is not skipped with reason `came-back`

#### Scenario: Throttled

- **GIVEN** a member's `lastSeenAt` was set 10 minutes ago
- **WHEN** the member makes another signed-in request
- **THEN** no database write happens for `lastSeenAt`

### Requirement: Activity timestamps are not in member or team reads

`lastSeenAt` and `profileUpdatedAt` SHALL be stored in `MemberActivity` and `TeamActivity`, not as Member or Team columns, and no member or team read route SHALL return them.

#### Scenario: Member profile read

- **GIVEN** a member with a `lastSeenAt`
- **WHEN** anyone reads `GET v1/members/:uid`
- **THEN** the response has no `lastSeenAt`, `profileUpdatedAt` or `activity`

### Requirement: Stop these emails

Every activation email SHALL end with the footer "Cheers, The LabOS Team", "You received this email because you are a member of the Protocol Labs network." and the links "Manage preferences" to `${WEB_UI_BASE_URL}/settings/email` and "Unsubscribe" to `${WEB_UI_BASE_URL}/settings/email/stop?token=<token>` (Figma "Activation email / Footer", changed after LAB-3506; LAB-3504). The token SHALL be signed with `ACTIVATION_EMAIL_TOKEN_SECRET`, carry purpose `activation-emails-stop`, the member uid and `emailHash` (the first 16 hex characters of sha256 of the trimmed, lower-cased recipient email; never the email itself), and be valid for 365 days. The email SHALL carry `List-Unsubscribe: <${WEB_API_BASE_URL}/v1/activation-emails/stop?token=<token>>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.

`POST v1/activation-emails/stop` SHALL take the token from the JSON body or the `token` query, set `activationEmailsEnabled` to false and return `{ email, activationEmailsEnabled: false }`, without sign-in. `email` SHALL be the member's current email only when it hashes to the token's `emailHash`; otherwise (the member changed email since, or the token has no `emailHash`) it SHALL be null. `POST v1/activation-emails/resume` SHALL do the same with true. A bad, expired or wrong-purpose token SHALL get 401; an unknown member 404. Repeating either call SHALL succeed. Stopping SHALL change no other email setting. PostHog SHALL get `activation-emails-stopped` / `activation-emails-resumed` with `via` (`link`, `list-unsubscribe`, `settings`) when the value changes.

#### Scenario: The footer links

- **WHEN** any activation email is rendered
- **THEN** its footer has "Manage preferences" to the email settings page and "Unsubscribe" to the stop page with the member's token, and no "Stop these emails" line

#### Scenario: One click stops them

- **GIVEN** a valid stop token
- **WHEN** the page posts it to `v1/activation-emails/stop`
- **THEN** the member's activation emails are off and the response has their email
- **AND** their digest and other email settings are unchanged

#### Scenario: A stop link from an old mailbox does not reveal the new email

- **GIVEN** a stop token issued to the member's old email, and the member has since changed email
- **WHEN** the page posts it to `v1/activation-emails/stop`
- **THEN** the member's activation emails are off and the response `email` is null

#### Scenario: Gmail one-click unsubscribe

- **WHEN** a mail client posts `List-Unsubscribe=One-Click` to the List-Unsubscribe URL
- **THEN** the member's activation emails are off

#### Scenario: Turn them back on

- **GIVEN** a member stopped activation emails
- **WHEN** the page posts the same token to `v1/activation-emails/resume`
- **THEN** activation emails are on again, still under the 7-day gap and each email’s repeat window

### Requirement: Preference in email settings

`GET` and `PUT v1/notification/settings/:memberUid/activation-emails` SHALL read and set `{ activationEmailsEnabled }` for the signed-in member themself (403 for anyone else), like the suggested-candidates preference.

#### Scenario: Turned off in settings

- **WHEN** a signed-in member sets `activationEmailsEnabled` to false for themself
- **THEN** activation emails are skipped for them with reason `opted-out`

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

### Requirement: J3 New roles for you

J3 SHALL go, through `ActivationEmailService.send` with kind `new-roles`, `profilePrompt: true`, no team and `notSeenSince` 30 days before the run, to a member who: has the `job_aspirant` policy; is not deleted; is not `Rejected` (access level) or `REJECTED` (approval); was not seen in the last 30 days (`MemberActivity.lastSeenAt` older, or none) and made no signal in that time (a signal is made on a visit, and `lastSeenAt` is collected only since LAB-3506); saved a role, marked interest in a role or applied to a role in the last 90 days (the signals); has no job alert with `deletedAt` null; and has at least one new matching role. A member SHALL get at most one J3 per run.

A new matching role is a role visible on the Job Board (`JobOpeningsQueryService.findNewMatchesSince`) that has a team, was published after the later of the member's `lastSeenAt` and their newest signal, is not a signal role, a role the member applied to (at any time) or a role of a team the member currently belongs to, and: (1) has a `roleCategory` equal (trimmed, case-blind) to the category of a signal role, a gate skipped when no signal role has a category; (2) has a title score of at least 1. The title score is the number of distinct signal title words that agree with a word of the role's title (`tokenizeJobMatchText`, with its stoplist, and the `hasJobTextMatch` rule: equal, or one a prefix of the other when both have 4 letters or more). The signal title words are, for each distinct signal role, the words of its title that are not generic job nouns, or all of them when every word is one; a generic job noun is a word that starts with a stem of `J3_GENERIC_TITLE_STEMS` (engineer, develop, manage, specialist, associate, analyst, director, coordinator, consultant, officer, representative). Category, department and seniority words SHALL NOT count on either side. The matched roles SHALL be ordered by title score (highest first), then `publishedAt` (newest first), then uid.

J3 SHALL filter the matched roles by location when the signal roles show one clear location (LAB-3535). Role views are not stored on the backend, so the signal is the same: the roles of the member's signals of the last 90 days (older ones never count). A `JobOpening.location` entry SHALL be compared trimmed, in lower case and with inner spaces collapsed; an empty entry SHALL be ignored, and an entry that contains a word or phrase of `J3_REMOTE_LOCATION_WORDS` (remote, anywhere, worldwide, work from home, wfh) is remote. A place is a non-empty entry that is not remote. A signal role is located when it has a place; each role SHALL count once, however many signals it has. The filter SHALL apply when at least 2 distinct located signal roles share a place; the shared places are the places every located signal role has. With fewer located roles, or none shared, the matches SHALL stay unchanged. With the filter on, a matched role SHALL stay only when it has a shared place, or is remote (a remote entry, or the work mode `remote` or `distributed`), or has no place and no remote entry (unknown); the others SHALL be dropped before {N}, the cards, the "New" badges and the "See all new roles" filter are worked out. A member with no match left SHALL get no J3 (`no-new-roles`).

The subject SHALL be "{N} new roles like the ones you viewed" ("1 new role like the ones you viewed" for one), with N the count of all new matching roles. The preheader SHALL be "Posted since you last visited. Keep your profile up to date so teams find you." The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "Last month you looked at {topics} roles. {N} new jobs were posted since. Keep your profile up to date so you don’t miss the next one." ("1 new job was posted since." for one), where {topics} is the 1 or 2 most frequent role categories of the signal roles joined with " and ", and the first sentence is "Last month you looked at a few roles." when no signal role has a category; up to 3 cards for the first 3 matched roles in that order, each with the team logo (or the team's initials), the role title, "{Team} · {locations}" (the team alone without a location), a "New" badge when the role was published at most 7 days ago, and "View role" to `/jobs/openings/<uid>`; the button "See all" to `/jobs?roleCategory=<A>|<B>&sort=newest` with every category of the matched roles that is also a signal category, most roles first (no `roleCategory` when a matched role has none or no signal role has a category), and, when the location filter is on, `location=<A>|<B>` with the stored entries of the matched roles that are a shared place or remote, most roles first (no `location` when a matched role has no such entry or an entry has `|`); the link "Keep your profile up to date" to the recipient's own member page, `/members/<member uid>`; then the shared activation footer. Every link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=j3`.

J3 SHALL run from a cron (`ACTIVATION_J3_CRON`, default Tuesday 09:00 UTC) only when `ACTIVATION_J3_ENABLED` is `true` in any letter case. `POST v1/service/activation-emails/new-roles/run` (service auth) SHALL run J3 for 1 to 20 given members, or for the cron's selection without `memberUids`, ignoring `ACTIVATION_J3_ENABLED` and keeping every J3 check and send rule. It SHALL report each member's status (`unknown-member`, `rejected`, `not-job-aspirant`, `has-job-alert`, `seen-recently`, `no-signals`, `no-new-roles` or `ran`), signal count, topics, role count, shown roles and recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each member with a new matching role, whatever the status, with a real stop token for that member, and, for each member found, `locationFilter`: `applied`, the shared `locations`, `locatedSignalRoleCount`, and `matchesBefore` and `matchesAfter`, the matching roles without and with the filter. A bad body SHALL get 400.

#### Scenario: New Rust roles

- **GIVEN** a Job Aspirant saved a Rust Engineer role 45 days ago, was last seen 40 days ago, and 3 Rust roles were published since
- **WHEN** J3 runs with sending on
- **THEN** they get "3 new roles like the ones you viewed" with 3 role cards

#### Scenario: More than 3 roles

- **GIVEN** 5 new matching roles
- **WHEN** J3 is rendered
- **THEN** the subject says 5, the email shows the 3 with the highest title score (the newest first among equal scores), and "See all" opens the board filtered by the signal categories of those roles

#### Scenario: Other category

- **GIVEN** a Job Aspirant whose signal roles are all GTM/Marketing roles, and a new Engineering role "Senior Software Engineer - Go & Rust, Blockchain Infrastructure"
- **WHEN** J3 runs
- **THEN** that role is not a matching role, whatever its title

#### Scenario: Generic title word

- **GIVEN** a Job Aspirant who saved a "Product Engineer" role in Engineering, and new Engineering roles "Backend Engineer" and "Product Engineering Lead"
- **WHEN** J3 runs
- **THEN** only "Product Engineering Lead" is a matching role, because "engineer" counts only for a title with no other word

#### Scenario: Stronger match first

- **GIVEN** a Job Aspirant who saved a "Rust Protocol Engineer" role, a new "Protocol Engineer (Rust)" role published 6 days ago and a new "Rust Engineer" role published yesterday
- **WHEN** J3 is rendered
- **THEN** "Protocol Engineer (Rust)" (score 2) is the first card, before the newer "Rust Engineer" (score 1)

#### Scenario: One clear location

- **GIVEN** a Job Aspirant saved two distinct roles in Berlin in the last 90 days, and new matching roles in Berlin, in New York, marked "Remote" and with no location were published since
- **WHEN** J3 runs
- **THEN** the email counts and shows the Berlin, remote and no-location roles, not the New York one, and "See all" adds the Berlin and remote entries as `location`

#### Scenario: No clear location

- **GIVEN** a Job Aspirant whose two located signal roles are in Berlin and in Paris, or who saved one Berlin role and applied to it, or whose second Berlin role is an application of 120 days ago
- **WHEN** J3 runs
- **THEN** the matches are not filtered by location

#### Scenario: Saved job alert

- **GIVEN** the aspirant has a job alert that is not deleted
- **WHEN** J3 runs
- **THEN** they get no J3

#### Scenario: No new matching roles

- **GIVEN** no matching role was published since the aspirant's last visit, or the only ones are at their own team or roles they applied to
- **WHEN** J3 runs
- **THEN** they get no J3

#### Scenario: Came back

- **GIVEN** the aspirant used LabOS 10 days ago
- **WHEN** J3 runs
- **THEN** they get no J3

#### Scenario: Recent signal without lastSeenAt

- **GIVEN** the aspirant has no `lastSeenAt` and saved a role 5 days ago
- **WHEN** J3 runs
- **THEN** they get no J3

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_J3_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no member is read and no email is sent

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
