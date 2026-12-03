## MODIFIED Requirements

### Requirement: J3 New roles for you

J3 SHALL go, through `ActivationEmailService.send` with kind `new-roles`, `profilePrompt: true`, no team and `notSeenSince` 30 days before the run, to a member who: has the `job_aspirant` policy; is not deleted; is not `Rejected` (access level) or `REJECTED` (approval); was not seen in the last 30 days (`MemberActivity.lastSeenAt` older, or none) and made no signal in that time (a signal is made on a visit, and `lastSeenAt` is collected only since LAB-3506); saved a role, marked interest in a role or applied to a role in the last 90 days (the signals); has no job alert with `deletedAt` null; and has at least one new matching role. A member SHALL get at most one J3 per run.

A new matching role is a role visible on the Job Board (`JobOpeningsQueryService.findNewMatchesSince`) that has a team, was published after the later of the member's `lastSeenAt` and their newest signal, is not a signal role, a role the member applied to (at any time) or a role of a team the member currently belongs to, and: (1) has a `roleCategory` equal (trimmed, case-blind) to the category of a signal role, a gate skipped when no signal role has a category; (2) has a title score of at least 1. The title score is the number of distinct signal title words that agree with a word of the role's title (`tokenizeJobMatchText`, with its stoplist, and the `hasJobTextMatch` rule: equal, or one a prefix of the other when both have 4 letters or more). The signal title words are, for each distinct signal role, the words of its title that are not generic job nouns, or all of them when every word is one; a generic job noun is a word that starts with a stem of `J3_GENERIC_TITLE_STEMS` (engineer, develop, manage, specialist, associate, analyst, director, coordinator, consultant, officer, representative). Category, department and seniority words SHALL NOT count on either side. The matched roles SHALL be ordered by title score (highest first), then `publishedAt` (newest first), then uid.

The subject SHALL be "{N} new roles like the ones you viewed" ("1 new role like the ones you viewed" for one), with N the count of all new matching roles. The preheader SHALL be "Posted since you last visited. Keep your profile up to date so teams find you." The body SHALL have, in order: the label "New roles for you"; "Hi {first name}," ("Hi there," without a name); "Last month you looked at {topics} roles. {N} new ones were posted since. Keep your profile up to date so you don’t miss the next one." ("1 new one was posted since." for one), where {topics} is the 1 or 2 most frequent role categories of the signal roles joined with " and ", and the first sentence is "Last month you looked at a few roles." when no signal role has a category; up to 3 cards for the first 3 matched roles in that order, each with the team logo (or the team's initials), the role title, "{Team} · {locations}" (the team alone without a location), a "New" badge when the role was published at most 7 days ago, and "View role" to `/jobs/openings/<uid>`; the button "See all new roles" to `/jobs?roleCategory=<A>|<B>&sort=newest` with every category of the matched roles that is also a signal category, most roles first (no `roleCategory` when a matched role has none or no signal role has a category); the link "Keep your profile up to date" to `/settings/profile`; then the shared activation footer. Every link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=j3`.

J3 SHALL run from a cron (`ACTIVATION_J3_CRON`, default Tuesday 09:00 UTC) only when `ACTIVATION_J3_ENABLED` is `true`. `POST v1/service/activation-emails/new-roles/run` (service auth) SHALL run J3 for 1 to 20 given members, or for the cron's selection without `memberUids`, ignoring `ACTIVATION_J3_ENABLED` and keeping every J3 check and send rule. It SHALL report each member's status (`unknown-member`, `rejected`, `not-job-aspirant`, `has-job-alert`, `seen-recently`, `no-signals`, `no-new-roles` or `ran`), signal count, topics, role count, shown roles and recipient result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each member with a new matching role, whatever the status, with a real stop token for that member. A bad body SHALL get 400.

#### Scenario: New Rust roles

- **GIVEN** a Job Aspirant saved a Rust Engineer role 45 days ago, was last seen 40 days ago, and 3 Rust roles were published since
- **WHEN** J3 runs with sending on
- **THEN** they get "3 new roles like the ones you viewed" with 3 role cards

#### Scenario: More than 3 roles

- **GIVEN** 5 new matching roles
- **WHEN** J3 is rendered
- **THEN** the subject says 5, the email shows the 3 with the highest title score (the newest first among equal scores), and "See all new roles" opens the board filtered by the signal categories of those roles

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
