## ADDED Requirements

### Requirement: J3 New roles for you

J3 SHALL go, through `ActivationEmailService.send` with kind `new-roles`, `profilePrompt: true`, no team and `notSeenSince` 30 days before the run, to a member who: has the `job_aspirant` policy; is not deleted; is not `Rejected` (access level) or `REJECTED` (approval); was not seen in the last 30 days (`MemberActivity.lastSeenAt` older, or none) and made no signal in that time (a signal is made on a visit, and `lastSeenAt` is collected only since LAB-3506); saved a role, marked interest in a role or applied to a role in the last 90 days (the signals); has no job alert with `deletedAt` null; and has at least one new matching role. A member SHALL get at most one J3 per run.

A new matching role is a role visible on the Job Board (`JobOpeningsQueryService.findNewMatchesSince`) that has a team, was published after the later of the member's `lastSeenAt` and their newest signal, shares a word with the title, category or department of a signal role (`tokenizeJobMatchText` and `hasJobTextMatch` against the role's title, category, department and seniority), and is not a signal role, a role the member applied to (at any time) or a role of a team the member currently belongs to.

The subject SHALL be "{N} new roles like the ones you viewed" ("1 new role like the ones you viewed" for one), with N the count of all new matching roles. The preheader SHALL be "Posted since you last visited. Keep your profile up to date so teams find you." The body SHALL have, in order: the label "New roles for you"; "Hi {first name}," ("Hi there," without a name); "Last month you looked at {topics} roles. {N} new ones were posted since. Keep your profile up to date so you don’t miss the next one." ("1 new one was posted since." for one), where {topics} is the 1 or 2 most frequent role categories of the signal roles joined with " and ", and the first sentence is "Last month you looked at a few roles." when no signal role has a category; up to 3 cards for the newest matching roles, each with the team logo (or the team's initials), the role title, "{Team} · {locations}" (the team alone without a location), a "New" badge when the role was published at most 7 days ago, and "View role" to `/jobs/openings/<uid>`; the button "See all new roles" to `/jobs?roleCategory=<A>|<B>&sort=newest` with every category of the matched roles (no `roleCategory` when a matched role has none); the link "Keep your profile up to date" to `/settings/profile`; then the shared activation footer. Every link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=j3`.

J3 SHALL run from a cron (`ACTIVATION_J3_CRON`, default Tuesday 09:00 UTC) only when `ACTIVATION_J3_ENABLED` is `true`. `POST v1/service/activation-emails/new-roles/run` (service auth) SHALL run J3 for 1 to 20 given members, or for the cron's selection without `memberUids`, ignoring `ACTIVATION_J3_ENABLED` and keeping every J3 check and send rule. It SHALL report each member's status (`unknown-member`, `rejected`, `not-job-aspirant`, `has-job-alert`, `seen-recently`, `no-signals`, `no-new-roles` or `ran`), signal count, topics, role count, shown roles and recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each member with a new matching role, whatever the status, with a real stop token for that member. A bad body SHALL get 400.

#### Scenario: New Rust roles

- **GIVEN** a Job Aspirant saved a Rust Engineer role 45 days ago, was last seen 40 days ago, and 3 Rust roles were published since
- **WHEN** J3 runs with sending on
- **THEN** they get "3 new roles like the ones you viewed" with 3 role cards

#### Scenario: More than 3 roles

- **GIVEN** 5 new matching roles
- **WHEN** J3 is rendered
- **THEN** the subject says 5, the email shows the 3 newest, and "See all new roles" opens the board filtered by the roles' categories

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

## MODIFIED Requirements

### Requirement: A sent activation email is tracked

After SES accepts an activation email, PostHog SHALL get `activation-email-sent` with the recipient's member uid as the distinct id and the properties `kind`, `teamUid` and the caller's `trackProperties` (for F1: `viewerCount`, `investorCount`, `missing`; for J3, `kind: new-roles`: `roleCount`, the count of all new matching roles, and `shownCount`, the role cards in the email). A dry run, a preview, a skip or an SES failure SHALL track nothing. A tracking failure SHALL be logged and SHALL not change the send result.

#### Scenario: F1 sent

- **WHEN** F1 is sent to a team lead about Acme with 3 viewers, 1 investor and missing focus areas
- **THEN** PostHog gets `activation-email-sent` with `kind: team-viewers`, Acme's uid, `viewerCount: 3`, `investorCount: 1` and `missing: ["focusAreas"]`

#### Scenario: J3 sent

- **WHEN** J3 is sent to a Job Aspirant with 5 new matching roles
- **THEN** PostHog gets `activation-email-sent` with `kind: new-roles`, `teamUid: null`, `roleCount: 5` and `shownCount: 3`

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset
- **WHEN** F1 runs
- **THEN** no `activation-email-sent` event is tracked
