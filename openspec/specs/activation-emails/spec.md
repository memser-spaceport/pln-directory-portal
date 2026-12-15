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

### Requirement: Activation emails use the member-services display name

The From header of an activation email SHALL be `"Protocol Labs - Member Services" <mailbox>`. The display name SHALL match the digest sender name. The mailbox SHALL be `SES_SOURCE_EMAIL` when that variable is set, and `no-reply@plnetwork.io` when it is not. The display name SHALL NOT come from an environment variable.

#### Scenario: SES source is set

- **GIVEN** `SES_SOURCE_EMAIL` is `labos@example.com`
- **WHEN** an activation email is sent
- **THEN** the From header is `"Protocol Labs - Member Services" <labos@example.com>`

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

### Requirement: LabOS gets a copy of F1, M1 and "Update your team" only

A real send of F1 (`team-viewers`), M1 (`member-viewers`) or "Update your team" (`team-update`, LAB-3606) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3, T2 and T3 SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, no email SHALL have a BCC.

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
- **WHEN** J3, T2 or T3 is sent
- **THEN** the email has no BCC

#### Scenario: Update your team

- **GIVEN** `LABOS_EMAIL` is `labos@example.com`
- **WHEN** "Update your team" is sent to a lead whose email is not that address
- **THEN** the email BCCs `labos@example.com`

### Requirement: Seven-day gap between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, J3, M1, "Update your team", T2, T3 and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); "Update your team" (LAB-3606) for the same member, whatever the team, only when none went out on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`); J3 (`J3_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. T2 (LAB-3625) SHALL go to the same member about the same team only once, ever (`teamUid` on the send row); a T2 about another team SHALL NOT block it. T3 (LAB-3626) SHALL go to the same member about the same viewed member only once, ever (`aboutMemberUid` on the send row); a T3 about another member SHALL NOT block it, and a T3 with no viewed member is blocked by any earlier T3. T2 and T3 together SHALL go to a member at most once in 30 UTC dates (`TEAM_MEMBER_FALLBACK_REPEAT_DAYS`, LAB-3624): neither when a T2 or a T3, about anything, went out to them on today's UTC date or the 29 UTC dates before it. Without it the 7-day gap alone would let a member who browses every week get T2 or T3 every Thursday or Friday, and F1, "Update your team", J3 and M1 would never reach them. Other kinds SHALL NOT count toward it, and it SHALL NOT block them. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, T2 Thursday, T3 Friday, 09:00 UTC). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, optional `aboutMemberUid` (the viewed member of a T3), `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted.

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

#### Scenario: T2 then T3

- **GIVEN** a member got T2 about Beta 20 UTC dates ago
- **WHEN** T3 or T2 about another team is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: T3 then T2

- **GIVEN** a member got T3 about Sam 10 UTC dates ago
- **WHEN** T2 or T3 about another member is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: Thirty UTC dates

- **GIVEN** a member's last T2 or T3 went out at 00:00 UTC 29 UTC dates before today
- **WHEN** T2 or T3 is sent for that member
- **THEN** it is skipped with reason `cap`; one sent a millisecond earlier, 30 UTC dates before today, does not block it

#### Scenario: Other kinds

- **GIVEN** a member got T2 or T3 8 days ago
- **WHEN** F1, J3, M1 or "Update your team" is sent for that member
- **THEN** it is sent; and F1, J3, M1 or "Update your team" 8 days ago does not block T2 or T3

### Requirement: F2, F3 and F4 are rules, not emails

The "Add a deal" (F2), "Add events you're going to" (F3) and "Set up Office Hours" (F4) rules SHALL only read: they say whether an item applies, else the first check that failed. None of them SHALL have a send kind, a cron or a service route of its own (LAB-3561, LAB-3605). The email that uses a rule SHALL pick the team leads with the F1 lead rule.

#### Scenario: No separate sends

- **WHEN** the registered crons and service routes are listed
- **THEN** none is for F2, F3 or F4, and F1, M1 and J3 each have one cron and one run route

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

### Requirement: Update your team, recipients

The "update your team" email (LAB-3606) SHALL go, through `ActivationEmailService.send` with kind `team-update`, the team's uid, `profilePrompt: false` and `notSeenSince: null`, to the approved current leads of a live team that is not hidden and that `TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS` (2) or more different signed-in members viewed in F1's window. The viewers SHALL be F1's (`TeamViewersService.viewerRows`, the last `TEAM_VIEWERS_WINDOW_DAYS`, 60 days): the team's own members, directory admins and deleted or rejected members do not count. Visitors who were not signed in SHALL NOT count toward the 2, and F1's minimum (`meetsF1Minimum`) SHALL NOT apply. A team below it SHALL get no email for any lead and the status `too-few-viewers`, checked after `hidden-team` and before the leads.

A team hidden from the public (`isTeamHiddenFromPublic`, access level `L0`) SHALL get no email at all, whatever it could show, and the status `hidden-team`: its page answers signed-out visitors with a 404. The leads SHALL be F1's (current lead role; not deleted, not rejected) whose member approval is `APPROVED` or `VERIFIED`, as for M1 (`M1_APPROVED_STATES`, LAB-3565). A lead who is `PENDING` or has no approval row SHALL be reported as `not-approved`.

Every email SHALL have the views block. The rows SHALL be, in this order: `focus-areas` when the team has no focus area; `office-hours` when the F4 rule applies to this lead, so two leads of one team can get different rows; `deal` when the F2 rule applies to the team; `events` when the F3 rule applies to the team. A team with no row SHALL still get the email.

A lead SHALL get at most one email per run: about the team with the most rows, the views block counted as one; then the team with the most viewers, visitors who were not signed in counted up to `F1_MAX_VISITORS_TOWARD_MIN` as in F1's ranking; then by team name. The same lead SHALL get it, about any team, only when none went out to them on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`, 14). The window is per lead so that two teams cannot take turns every week and keep M1 and J3 behind the 7-day gap. After a skip no other team SHALL be tried. A real send SHALL BCC `LABOS_EMAIL` as F1 does.

#### Scenario: Viewers and three things to do

- **GIVEN** a team with 5 viewers, 3 of them signed in, a project, no deal, no upcoming event, no focus area, and a matching event in 10 days
- **WHEN** the run renders
- **THEN** each lead's email has the views block and the rows `focus-areas`, `deal` and `events`

#### Scenario: Two signed-in viewers and nothing to do

- **GIVEN** a team with exactly 2 signed-in viewers, no visitors and no row
- **WHEN** the run starts
- **THEN** each lead gets the email with the views block only

#### Scenario: Three signed-in viewers

- **GIVEN** a team with 3 signed-in viewers and no visitors, under F1's minimum of 4
- **WHEN** the run starts
- **THEN** each lead gets the email

#### Scenario: One signed-in viewer and many visitors

- **GIVEN** a team with 1 signed-in viewer, 50 visitors who were not signed in, and every row
- **WHEN** the run starts or renders
- **THEN** its status is `too-few-viewers`, no lead gets an email and no lead is listed

#### Scenario: Office Hours depends on the lead

- **GIVEN** two leads of one team, and only one has no Office Hours, 2 signed-in profile viewers and `oh.supply.write`
- **WHEN** the run renders
- **THEN** only that lead's email has the `office-hours` row

#### Scenario: A lead of two teams

- **GIVEN** a lead of two teams with enough signed-in viewers, one with 9 viewers and no rows, the other with 3 rows
- **WHEN** the run starts
- **THEN** the lead gets one email, about the team with 3 rows

#### Scenario: A lead of two teams, one under the viewer rule

- **GIVEN** a lead of two teams, one with 2 signed-in viewers and no rows, the other with 1 signed-in viewer, 50 visitors and 3 rows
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

### Requirement: Update your team, content

The subject SHALL be F1's: "{N} people viewed {Team} in the last 2 weeks", and the preheader F1's. The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date."; F1's viewers card "{N} viewers in the last 2 weeks" with the role mix; the card with the rows, only when there is one, titled "Reach more of the network: add what’s missing to {Team}’s profile"; both card titles in Inter 16/24 medium (500), as F1's card; the button "Keep your team profile up to date" to the team page; the button "See who viewed {Team}" to the viewers page, unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`; then the shared activation footer. N SHALL be F1's count: signed-in viewers and visitors who were not signed in. In every "{Team}’s" a name ending in "s" SHALL take only the apostrophe ("Protocol Labs’").

Each row SHALL start with its icon, 20px square in the link colour (#1B4DFF), 2px below the top of the title's 24px line and 12px before the text, from `{WEB_UI}/images/email/email-icon-<name>@3x.png` (a 60x60 PNG; email clients draw no SVG): `target` for focus areas, `clock` for Office Hours, `tag` for the deal and `calendar-blank` for events (Phosphor, regular). Then a semibold 15/24 title that is the row's link, and one line of detail: "Add focus areas", with "Show what your team works on.", to the team profile; "Set up Office Hours", with "{N} members viewed your profile this month.", to the lead's own profile; "Add a deal for network teams", with "Increase your product’s reach with a deal, like 10% off.", to the Deals page; "Add events you’re going to", with "{Event} is in {City} on {dates}." for the team's first matching event (F3's order, place and dates), to the Events section of the team profile (`#events`). Every link of the body SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=team_update`. The email SHALL name no viewer.

#### Scenario: The viewers page is off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false`
- **WHEN** the email is rendered
- **THEN** it has no "See who viewed {Team}"

#### Scenario: An online event

- **GIVEN** the team's first matching event has no place
- **WHEN** the email is rendered
- **THEN** the row says "{Event} is on {dates}."

#### Scenario: The title of the to-do card

- **GIVEN** the teams "Acme" and "Protocol Labs", each with a row
- **WHEN** their emails are rendered
- **THEN** the card titles are "Reach more of the network: add what’s missing to Acme’s profile" and "… to Protocol Labs’ profile"

#### Scenario: No row

- **GIVEN** the team "Acme" with 2 signed-in viewers and no row
- **WHEN** its email is rendered
- **THEN** the subject is "2 people viewed Acme in the last 2 weeks", and the email has the viewers card and the buttons and no to-do card

#### Scenario: Row icons

- **GIVEN** a lead with all four rows
- **WHEN** the email is rendered
- **THEN** the rows start with the target, clock, tag and calendar icons, in that order, each 20x20 with an empty alt text

### Requirement: Update your team, schedule and on-demand run

The email SHALL run from a cron (`ACTIVATION_TEAM_UPDATE_CRON`, default Monday 09:00 `America/New_York`, F1's slot) only when `ACTIVATION_TEAM_UPDATE_ENABLED` is `true` in any letter case, for every live team or only for those in `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` (comma list) when it is set. The run SHALL log, for each lead it tries, the team, its viewer count, the rows and the result, also in a dry run.

`POST v1/service/activation-emails/team-update/run` (service auth) SHALL run it for 1 to 20 given teams, ignoring `ACTIVATION_TEAM_UPDATE_ENABLED` and `ACTIVATION_TEAM_UPDATE_TEAM_UIDS` and keeping every rule. It SHALL report each team's status (`unknown-team`, `hidden-team`, `too-few-viewers`, `no-leads` or `ran`, the first that applies), viewer count, signed-in viewer count and whether the team has enough signed-in viewers (`viewsBlock`), and each lead's rows and result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each approved lead of a team with enough signed-in viewers, with a real stop token for that lead, also inside a repeat window and for each of a lead's teams. A bad body, one without teams, or one with an unknown key SHALL get 400.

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

### Requirement: T2 Viewed a team, who gets it

T2 "Viewed a team" (LAB-3625, kind `viewed-team`) SHALL go to a member (the viewer) about a team when all of these hold at the run's time:

- the viewer opened that team's page (`TeamPageViewDay`) on at least 2 different UTC dates (`T2_MIN_VIEW_DAYS`) from the 30th UTC date before the run's date on (`T2_VIEW_WINDOW_DAYS`);
- the viewer did not open that team's page on the run's UTC date or the 6 UTC dates before it (`T2_QUIET_DAYS`);
- the viewer never sent an intro request to that team (`IntroRequest` with type `TEAM` and `targetUid` the team), at any time;
- the viewer has no current role on that team (no end date, or an end date after the run);
- the team is live (not `INACTIVE`) and not `L0` (a team with no access level counts as public);
- the viewer is not deleted, not rejected (`accessLevel` `Rejected` or approval `REJECTED`) and approved (`M1_APPROVED_STATES`; `PENDING` or no approval row is `not-approved`);
- the viewer does not hold the PL Infra policy (`pl-infra`);
- the viewer can send an intro request, that is has a current role on a PL Portfolio team (the rule of `IntroRequestsService.findEligibleRequester`, shared through `intro-requester-where.ts`); the team page shows "Request an intro" only to such members, so others SHALL get status `cannot-request-intro`;
- no T2 about that team went to the viewer before, ever.

A viewer SHALL get at most one T2 per run: of the teams that pass, the one with the most view days, then the latest view, then the lowest team uid. When the first team fails a check, the next one that passes SHALL be used. The send SHALL go through `ActivationEmailService.send` with `notSeenSince: null` and `profilePrompt: false`, so the 7-day gap after any activation email, the opt-out and the once-per-team rule also apply there.

#### Scenario: Two view days last month

- **GIVEN** a member viewed Acme on 2 UTC dates in the last 30, none in the last 7, and never asked for an intro to Acme
- **WHEN** T2 runs
- **THEN** they get "Want an intro to Acme?" once

#### Scenario: Intro already requested

- **GIVEN** the member sent an intro request to Acme at any time
- **WHEN** T2 runs
- **THEN** there is no T2 about Acme (status `requested-intro`)

#### Scenario: T2 about the team before

- **GIVEN** the member got T2 about Acme before
- **WHEN** T2 runs again on any later week
- **THEN** there is no T2 about Acme (status `already-sent`, and the send is skipped with `cap`)

#### Scenario: Any activation email this week

- **GIVEN** the member got any activation email on today's UTC date or the 6 before it
- **WHEN** T2 runs
- **THEN** the send is skipped with reason `cap`

#### Scenario: Still looking

- **GIVEN** the member viewed Acme on 2 UTC dates 3 weeks ago and again yesterday
- **WHEN** T2 runs
- **THEN** there is no T2 about Acme (status `viewed-recently`)

#### Scenario: Two teams

- **GIVEN** a member qualifies for Acme with 3 view days and for Beta with 2
- **WHEN** T2 runs
- **THEN** they get T2 about Acme only, and Beta has status `not-picked`

#### Scenario: No Request an intro button

- **GIVEN** a member who qualifies has no current role on a PL Portfolio team
- **WHEN** T2 runs
- **THEN** there is no T2 (status `cannot-request-intro`)

### Requirement: T2 Viewed a team, the email

The T2 email SHALL have the subject "Want an intro to {Team}?", the preheader "We can help you get in touch with them.", then "Hi {first name}," ("Hi there," without a name), "You viewed {Team}’s profile last month. We can help you get in touch with them." ("{Team}’" for a name ending in s), a card with the team logo (its initials when there is none, and as the logo's alt text), the team name and its short description (left out when blank), and one button "Request an intro" that opens the team page `{WEB_UI_BASE_URL}/teams/{teamUid}` with the shared activation UTM parameters and `utm_campaign=t2`. It SHALL end with "Cheers," "The LabOS Team" and the shared activation footer. It SHALL NOT be copied to `LABOS_EMAIL`. A sent T2 SHALL be tracked with `teamUid` and `viewDays`.

#### Scenario: A team without a logo

- **GIVEN** the team has no logo
- **WHEN** T2 is built
- **THEN** the card shows the team's initials

### Requirement: T2 Viewed a team, schedule and on-demand run

T2 SHALL run from a cron (`ACTIVATION_T2_CRON`, default Thursday 09:00 UTC, after F1 or "Update your team" on Monday, J3 on Tuesday and M1 on Wednesday) only when `ACTIVATION_T2_ENABLED` is exactly `true`, for every member or only those in `ACTIVATION_T2_MEMBER_UIDS` (comma list) when it is set. `ACTIVATION_EMAIL_DRY_RUN` and `IS_EMAIL_ENABLED` SHALL apply as for every activation email.

`POST v1/service/activation-emails/viewed-team/run` (service auth) SHALL run T2 for 1 to 20 given viewers (`memberUids` is required, LAB-3624: only the cron runs every member), ignoring `ACTIVATION_T2_ENABLED` and keeping every rule. It SHALL report one entry per viewer and team with the status (the first failing check: `unknown-member`, `rejected`, `not-approved`, `pl-infra`, `cannot-request-intro`, `no-view`, `team-member`, `requested-intro`, `viewed-recently`, `already-sent`, `not-picked`, or `ran`), the view days and the last view, and the send result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of every pair. A bad body or one with an unknown key SHALL get 400.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_T2_ENABLED` is unset or `TRUE`
- **WHEN** the cron fires
- **THEN** nothing is read and no email is sent

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "memberUid": ["m1"] }`
- **THEN** it answers 400 and runs nothing

#### Scenario: No member list

- **WHEN** the route gets no body, `{}` or `{ "renderOnly": true }`
- **THEN** it answers 400 and runs nothing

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

### Requirement: Email masthead logo in dark mode

The masthead of every email on the shared layout (`emailShell`: the activation emails F1, M1, J3, "Update your team", T2 "Viewed a team" and T3 "Viewed a member", and the job-match suggested-candidates, candidate-intro and time-request emails) SHALL show the black Protocol Labs logo with a white outline, `{WEB_UI}/images/email/digest-logo-protocol-labs.png` (the digest's file), at 198x49 so that the logo itself stays about 193px wide. The outline SHALL keep the logo visible when Gmail's forced dark mode darkens the header, which it does to backgrounds and text but never to images.

#### Scenario: Gmail dark mode

- **GIVEN** a Gmail app in dark mode, which darkens the white header
- **WHEN** an email on the shared layout is opened
- **THEN** the logo stays visible through its white outline

#### Scenario: Light mode

- **GIVEN** a mail app in light mode
- **WHEN** the email is opened
- **THEN** the outline does not show on the white header and the logo looks as before
