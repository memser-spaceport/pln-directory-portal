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

A real send of F1 (`team-viewers`) or M1 (`member-viewers`) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3, F2 (`add-deal`), F4 (`office-hours`) and T2 (`viewed-member`) SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, F1 and M1 SHALL have no BCC.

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

### Requirement: 90-day pause after a profile update

For a profile-prompt email (`profilePrompt: true`, today J3 and M1), a member whose `profileUpdatedAt` is within 90 days SHALL be skipped with reason `profile-updated`. For a profile-prompt email about a team (`teamUid` given), the team's `profileUpdatedAt` within 90 days SHALL also skip it. F1 (LAB-3534), F2 (LAB-3598), F4 (LAB-3596) and T2 (LAB-3600) are not profile-prompt emails: a recent update of the recipient's profile or of the team profile SHALL NOT skip them. `MemberActivity.profileUpdatedAt` SHALL be set when the signed-in member edits their own profile through the app: `PUT v1/member/:uid`, `PATCH v1/members/:uid`, `PATCH members/:uid/self-role`, `DELETE members/:uid/image`, `PUT members/:uid/investor-profile`, the `v1/member-experiences` create, update and delete routes, and `POST members/:uid/cv-imports/apply`. `TeamActivity.profileUpdatedAt` SHALL be set when a signed-in member of the team (any team role) edits the team through the app: `PUT v1/teams/:uid`, `PATCH v1/teams/:uid/profile-update`, the team asks route, a deal submission for the team, and an IRL guest add or edit that carries the team. Background jobs, the back office, MCP tools, an admin editing another member's profile and a directory admin editing a team they are not a member of SHALL NOT set them.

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

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `outsideNetworkCount` (the part of `viewerCount` that was not signed in, LAB-3556), `investorCount`, `missing`; for J3, `kind: new-roles`: `roleCount`, the count of all new matching roles, `shownCount`, the role cards in the email, and `locationFilterApplied`, whether the J3 location filter was on; for M1, `kind: member-viewers`: `viewerCount`, `investorCount`, `missing`; for F4, `kind: office-hours`: `viewerCount`; for T2, `kind: viewed-member`: `viewedMemberUid` and `action`, `book-office-hours` or `view-profile`; F2, `kind: add-deal`, has none). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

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

A member SHALL get no activation email, of any kind (F1, F2, F3, J3, M1, F4, T2 and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); J3 (`J3_REPEAT_DAYS`), F4 (`F4_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. F3 (LAB-3599) SHALL use the same 30 UTC dates (`F3_REPEAT_DAYS`), for the same member and the same team. F2 (LAB-3598) for the same member and the same team only once, ever, with no window. T2 (LAB-3600) for the same member and the same viewed member only once, ever, with no window. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, F4 Thursday, F3 Friday, T2 Saturday, 09:00 UTC; F2 has no cron). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, optional `aboutMemberUid`, the viewed member of a T2, `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted. An F1 send SHALL BCC `LABOS_EMAIL` when that value is set and it is not the recipient address; no other kind is copied.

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

#### Scenario: T2 about the same member again

- **GIVEN** a member who got T2 about Maya 400 days ago
- **WHEN** T2 about Maya is sent to them
- **THEN** it is skipped with reason `cap`; T2 about another member is sent

### Requirement: F4 Set up Office Hours

F4 (LAB-3596) SHALL go, through `ActivationEmailService.send` with kind `office-hours`, `profilePrompt: false`, no team and `notSeenSince: null`, to a member who passes these checks, in this order: the member exists and is not deleted (else `unknown-member`); is not `Rejected` (access level) or `REJECTED` (approval) (else `rejected`); is a current lead of a live team by the F1 rule, a lead role with no end date or one in the future on a team that is not `INACTIVE` (else `not-team-lead`); has no Office Hours, `officeHours` null or blank (else `has-office-hours`); has at least 2 (`F4_MIN_VIEWERS`) different viewers (else `too-few-viewers`); and can set up Office Hours on their own profile: they hold the effective `oh.supply.write` permission (access-control-v2: policies and direct grants) or are a directory admin (else `no-office-hours-access`, also when that lookup fails). The viewers SHALL be the signed-in viewers M1 uses (`member-viewers` MV-1: `MemberProfileViewDay` rows of the last 30 UTC days, without the member's own views and without deleted or rejected viewers). Visitors who were not signed in SHALL NOT count, neither toward the minimum nor in the email. A member SHALL get at most one F4 per run, also when they lead several teams.

The subject SHALL be "Let members book time with you" and the preheader "{N} members viewed your profile this month.", where N is the number of viewers. The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "{N} members viewed your profile this month. Set up Office Hours so they can book a slot with you."; a card with two steps, each with an empty circle: "Add your calendar link" with "Calendly, Cal.com or Google Calendar" under it, and "Members book from your profile" (the Figma step "Pick a slot length" is left out: LabOS has no such setting); the one button "Set up Office Hours" to the member's own profile `/members/<uid>`, which has the Office Hours section; then the shared activation footer. The link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=f4`. The email SHALL name no viewer.

F4 SHALL run from a cron (`ACTIVATION_F4_CRON`, default Thursday 09:00 UTC) only when `ACTIVATION_F4_ENABLED` is `true`, for every member, or only the members in `ACTIVATION_F4_MEMBER_UIDS` (comma list) when it is set. The run SHALL log how many members have enough viewers, how many are eligible, the count of each other status, and the count of each send result. `POST v1/service/activation-emails/office-hours/run` (service auth) SHALL run F4 for 1 to 20 given members, or for the cron's selection without `memberUids`, ignoring `ACTIVATION_F4_ENABLED` and keeping every F4 check and send rule. It SHALL report each member's status, viewer count and recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each known member, whatever the status, with a real stop token for that member. A bad body, or one with an unknown key, SHALL get 400.

#### Scenario: Team lead with 2 viewers

- **GIVEN** a team lead with no Office Hours whose profile 2 different signed-in members viewed in the last 30 days
- **WHEN** F4 runs
- **THEN** they get "Let members book time with you"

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

### Requirement: F3 Add events you're going to, who gets it

F3 (LAB-3599, kind `team-events`) SHALL go to the team leads F1 picks (a current `teamLead` role; a member who is not deleted, not access level `Rejected` and not approval `REJECTED`) of each non-`INACTIVE` team that is public, has at least one matching event and lists no upcoming event. A team whose profile a logged-out visitor can't open (access level `L0`, `isTeamHiddenFromPublic`) SHALL NOT get F3; F1's lead rule does not change.

A matching event SHALL be approved and not deleted, start after now and within the next 30 days (`F3_EVENT_WINDOW_DAYS`), belong to a gathering (without one nobody can be marked as going), and match the team by city or by focus area:

- City: the city of one of the team's locations (`location`, `locations`) SHALL be the city of the gathering, of the event's place, or of the venue address. The city of a label is its text up to the first comma; a venue address can give more than one, each comma-separated part without its words that contain a digit. Names SHALL be compared without letter case, accents and repeated spaces, and after a small alias map ("New York City" and "NYC" are New York, "Bengaluru" is Bangalore, "Lisboa" is Lisbon, "DC" is Washington).
- Not a city: "Others", a country name, also a short, old or common one ("USA", "Turkey", "England"), and a US state. A city-state such as Singapore SHALL stay a city. "New York" and "Washington" SHALL be the city, except as the last part of an address before the country when an earlier part without a number can be the city ("Rochester, New York 14604").
- Two countries: when both sides name a country and the countries differ, the city SHALL NOT match. The country is the last part of the label that names one, else the one stored with the gathering or the place. A US state means the United States. A side that names no country SHALL match any.
- Online: an event with format `VIRTUAL` SHALL NOT match by city.
- Focus area: one of the event's tags SHALL equal, without letter case, the title of one of the team's focus areas or of its top-level area. The events portal's codes SHALL be read as `FA1` Digital Human Rights, `FA2` Economies & Governance, `FA3` AI & Robotics and `FA4` Neurotech.

A team SHALL count as listing an upcoming event when its profile's Events section has one (a current team member going to a visible event that has not ended, with `showOnProfile` true) or when the team itself is associated with such an event (`PLEventAssociation`, for example as host).

There SHALL be no attendance threshold. F3 SHALL go through `ActivationEmailService.send` with the team's uid, `profilePrompt: false` and no came-back check, and SHALL NOT be copied to `LABOS_EMAIL`. On top of the 7-day gap, the same member SHALL get F3 about the same team only when none went out on today's UTC date or the 29 UTC dates before it (`F3_REPEAT_DAYS`); a send about another team SHALL NOT block it. A lead SHALL get at most one F3 per run, about the team whose first event is a city match, then starts soonest, then by team name; a team already mailed to that lead inside the repeat window SHALL be skipped with reason `cap` and the next team tried. When the send itself is skipped, no other team SHALL be tried.

#### Scenario: City match

- **GIVEN** Acme's location is "Lisbon, Portugal", it lists no upcoming event, and an approved event of the gathering "lisbon" starts in 10 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event

#### Scenario: City only in the venue address

- **GIVEN** Acme's location is "San Francisco, United States" and an event of the gathering "USA" at "415 Mission St, San Francisco, CA 94105, USA" starts in 4 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event, and the leads of a team whose location is "USA" do not

#### Scenario: Same city name in another country

- **GIVEN** Acme's location is "Cambridge, MA" and an event of the gathering "Cambridge, United Kingdom" starts in 10 days
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3; a team in "London, Canada" still matches a gathering "London" with no country

#### Scenario: Another name of the city

- **GIVEN** Acme's location is "New York City, NY, United States" and an event of the gathering "new york" starts in 10 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event

#### Scenario: State in the venue address

- **GIVEN** Acme's location is "New York, United States" and an event of the gathering "USA" at "10 Main St, Rochester, New York 14604, USA" starts in 10 days
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3

#### Scenario: Focus area match

- **GIVEN** Acme has the focus area "Robotics" under "AI & Robotics", no location, and an event tagged `FA3` starts in 10 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event

#### Scenario: More than 30 days out

- **GIVEN** the only event in Acme's city starts in 31 days
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3

#### Scenario: The team lists an upcoming event

- **GIVEN** an event in Acme's city starts in 10 days, and a current Acme member is going to another event that has not ended, shown on their profile
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3

#### Scenario: A team that is not public

- **GIVEN** an event in Acme's city starts in 10 days and Acme's access level is `L0`
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3 and Acme's status is `team-not-public`; with access level `L1` or none, its leads get F3

#### Scenario: The same team inside 30 days

- **GIVEN** a lead of Acme got F3 about Acme 29 UTC dates ago
- **WHEN** F3 runs
- **THEN** that lead does not get F3 about Acme, with reason `cap`; one UTC date later they do

#### Scenario: Another activation email inside 7 days

- **GIVEN** a lead of Acme got M1 two days ago
- **WHEN** F3 runs
- **THEN** the lead is skipped with reason `cap`, and no other team of that lead is tried in this run

### Requirement: F3 Add events you're going to, the email

The email SHALL follow Figma 13465:3598. The first matching event is {Event}; city matches SHALL come before focus area matches, each soonest first. The subject SHALL be "Is {Team} going to {Event}?" and the preheader "{Event} is in {City} on {dates}. Is {Team} going?". The body SHALL have, in order: "Hi {first name},"; "{Event} is in {City} on {dates}. If {Team} is going, add it to your team profile so members at the event know to look for you. More events coming up in your network:", without its last sentence when there is one event; a card for each of the first 3 matching events (`F3_MAX_CARDS`, the number the design draws) with the month and day of its start, its name, "{City} · {dates}" and the link "Mark as going"; the button "See all upcoming events"; the link "Add an event that isn’t listed"; then the shared activation footer. {City} SHALL be the city the team shares with the event, in the team's spelling; for a focus area match, the gathering, or the city of the event's place when the gathering is not a city. "in {City}" and "{City} · " SHALL be left out for an online event and an event with no known place. Dates SHALL be in the event's own time zone, else its gathering's, else UTC. The email SHALL show no count of members.

"Mark as going" SHALL open the event's drawer on `/events/all?event=<uid>`, the button `/events/all`, and "Add an event that isn’t listed" `/events/submit?team=<uid>`, or `/events/all` while `EVENTS_LOCAL_SUBMIT_ENABLED` is not `true` and that page does not exist. Every link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=f3`.

#### Scenario: Three events

- **GIVEN** FIL Dev Summit in Lisbon on Dec 9 to 11 is Acme's first of four matching events
- **WHEN** F3 is rendered for its lead
- **THEN** the subject is "Is Acme going to FIL Dev Summit?", the preheader is "FIL Dev Summit is in Lisbon on Dec 9–11. Is Acme going?", and there are three cards, each with "Mark as going", and no member count

#### Scenario: One event

- **GIVEN** Acme has one matching event
- **WHEN** F3 is rendered
- **THEN** there is one card and no "More events coming up in your network:"

### Requirement: F3 Add events you're going to, schedule and on-demand run

F3 SHALL run from a cron (`ACTIVATION_F3_CRON`, default Friday 09:00 UTC) only when `ACTIVATION_F3_ENABLED` is `true` in any letter case, for every team or only for those in `ACTIVATION_F3_TEAM_UIDS` when it is set. The run SHALL log, for each lead it tries, the team, the events in the email and the result, also in a dry run, and SHALL log how many matching teams it left out as `team-not-public` and as `lists-events`. `POST v1/service/activation-emails/team-events/run` (service auth) SHALL run F3 for 1 to 20 given teams, ignoring `ACTIVATION_F3_ENABLED` and `ACTIVATION_F3_TEAM_UIDS` and keeping every send rule. It SHALL report each team's status (`unknown-team`, `no-matching-events`, `team-not-public`, `lists-events`, `no-leads`, `ran`), its matching events and its recipient results. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each team that has a matching event. A bad body, also one with an unknown key (`renderonly`), SHALL get 400. A sent F3 SHALL be tracked with `eventCount` (all matching events), `shownCount` (the cards) and `cityMatchCount`.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_F3_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no event or team is read and no email is sent

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset and Acme has a matching event
- **WHEN** F3 runs
- **THEN** the log names the lead, Acme and the event, and nothing is sent or recorded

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

### Requirement: T2 Viewed a member

T2 (LAB-3600) SHALL go, through `ActivationEmailService.send` with kind `viewed-member`, `aboutMemberUid` the viewed member, `profilePrompt: false`, no team and `notSeenSince: null`, to a member (the viewer) who opened another member from a team page 30 to 36 UTC dates before the run and has no later view of them, no Office Hours request and no intro request to them since.

Profile views do not record where they came from, so "from a team page" SHALL be inferred: on the same UTC day the viewer opened the page (`TeamPageViewDay`) of a team that is not `INACTIVE` and not `L0` (hidden from the public) and the profile (`MemberProfileViewDay`) of a current member of that team, a role with no end date or one in the future. The window is 7 UTC dates wide, so with the weekly run each view date falls into one run. With several such days in the window the last one SHALL count. With several teams on that day the email SHALL name the viewed member's main team, else the team the viewer opened last.

The viewer and the viewed member SHALL pass these checks, in this order: the viewer exists and is not deleted (else `unknown-member`); is not `Rejected` (access level) or `REJECTED` (approval) (else `rejected`); is approved, `APPROVED` or `VERIFIED` (else `not-approved`); has such a view (else `no-view`, only for members given to the service route); the viewed member is not deleted, not rejected and shown in the directory (else `viewed-member-hidden`); the two share no team where both have a current role (else `same-team`); the viewer has no view of that member on a later UTC day (else `viewed-again`); the viewer made no Office Hours request to that member since 00:00 UTC of the view's day, a `TimeRequest`, or a `MemberInteraction` of type `SCHEDULE_MEETING` or `BROKEN_OH_BOOKING_ATTEMPT` (else `requested-office-hours`); the viewer made no intro request for that member since then, an `IntroRequest` of type `MEMBER` (else `requested-intro`); no T2 about that member went to the viewer before (else `already-sent`). A viewer SHALL get at most one T2 per run, about the member they viewed last; the others are `not-picked`.

T2 is about a view of one week, so a T2 that the 7-day gap skips SHALL NOT be sent by a later run.

The viewed member SHALL NOT be told: no email, copy or notification goes to them.

The subject SHALL be "Still want to connect with {name}?". The body SHALL have, in order: "Hi {viewer's first name}," ("Hi there," without a name); "Last month you opened {name}'s profile from the {team} team page."; a card with the member's photo or initials, name, "{role} · {team}" and "{city}, {country}"; one button; then the shared activation footer. Unknown parts SHALL be left out. The button SHALL open the viewed member's profile `/members/<uid>` with `utm_source=activation_email&utm_medium=email&utm_campaign=t2`.

When the viewed member has Office Hours (`officeHours` is not blank) and the viewer can book them (the effective `oh.demand.read` permission, without which the profile shows no "Schedule Meeting"), the button SHALL be "Book office hours", the preheader "{first name} holds office hours. Book a slot from the profile.", the body SHALL add "{first name} holds office hours, so you can book time directly.", and the card SHALL add "Holds office hours" before the place. Otherwise the button SHALL be "View {first name}'s profile", the preheader "You opened {first name}'s profile last month.", and the email SHALL NOT mention Office Hours. A failed permission lookup SHALL count as no.

T2 SHALL run from a cron (`ACTIVATION_T2_CRON`, default Saturday 09:00 UTC) only when `ACTIVATION_T2_ENABLED` is `true`, for every viewer, or only the viewers in `ACTIVATION_T2_MEMBER_UIDS` (comma list) when it is set. The run SHALL log how many views it checked, how many are eligible, the count of each other status, and the count of each send result. `POST v1/service/activation-emails/viewed-member/run` (service auth) SHALL run T2 for 1 to 20 given viewers, or for the cron's selection without `memberUids`, ignoring `ACTIVATION_T2_ENABLED` and keeping every T2 check and send rule. It SHALL report each viewer and viewed member with the status, the team, the day, the button and the recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each known pair, whatever the status. A bad body, or one with an unknown key, SHALL get 400.

#### Scenario: Viewed a member with Office Hours

- **GIVEN** an approved member with `oh.demand.read` who opened Lattice Compute's page and, the same UTC day, the profile of its current member Maya, who has Office Hours, 32 UTC dates ago, and did nothing about Maya since
- **WHEN** T2 runs
- **THEN** they get "Still want to connect with Maya Okonkwo?" with the button "Book office hours", and Maya gets nothing

#### Scenario: No Office Hours, or the viewer cannot book

- **GIVEN** the same view, and Maya has no Office Hours, or the viewer does not hold `oh.demand.read`
- **WHEN** T2 runs
- **THEN** the button is "View Maya's profile" and the email does not mention Office Hours

#### Scenario: Team page on another day

- **GIVEN** a member who opened Maya's profile 32 UTC dates ago and her team's page the day after
- **WHEN** T2 runs
- **THEN** they get no T2

#### Scenario: Outside the window

- **GIVEN** a qualifying view 29 or 37 UTC dates ago
- **WHEN** T2 runs
- **THEN** no T2 is sent about it

#### Scenario: Came back to the member

- **GIVEN** a qualifying view, and the viewer opened Maya's profile again 10 days later, from anywhere
- **WHEN** T2 runs
- **THEN** no email is sent (`viewed-again`)

#### Scenario: Asked for Office Hours

- **GIVEN** a qualifying view, and the viewer booked Maya's Office Hours, tried a broken booking link or sent a time request on that day or later
- **WHEN** T2 runs
- **THEN** no email is sent (`requested-office-hours`)

#### Scenario: Asked for an intro

- **GIVEN** a qualifying view, and the viewer requested an intro to Maya on that day or later
- **WHEN** T2 runs
- **THEN** no email is sent (`requested-intro`); an intro request to Maya's team, or one before that day, does not count

#### Scenario: L0 team

- **GIVEN** a view of Maya on the day the viewer opened the page of her only team, which is `L0` now
- **WHEN** T2 runs
- **THEN** they get no T2 about her

#### Scenario: Teammates

- **GIVEN** a qualifying view between two members who both have a current role on one team, the viewed team or another
- **WHEN** T2 runs
- **THEN** no email is sent (`same-team`)

#### Scenario: Two members in one week

- **GIVEN** a viewer with qualifying views of two members
- **WHEN** T2 runs
- **THEN** they get one T2, about the member they viewed last, and the other is `not-picked`

#### Scenario: Another activation email within 7 days

- **GIVEN** a qualifying viewer who got F4 on Thursday
- **WHEN** T2 runs on Saturday
- **THEN** they are skipped with reason `cap`

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** T2 runs
- **THEN** each viewer who would get it is logged, with the total, and nothing is sent or recorded

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_T2_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no view is read and no email is sent
