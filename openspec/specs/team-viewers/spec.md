# team-viewers Specification

## Purpose

F1 "Who viewed your team" (LAB-3504): which members count as viewers of a team, the viewers page API for team leads and directory admins, and the monthly F1 email to team leads built on the same viewers.

## Requirements

### Requirement: TV-1. Who counts as a viewer of a team

A viewer of a team SHALL be a member with at least one `TeamPageViewDay` row for the team in the last 30 UTC days, today included. The team SHALL exist and not be `INACTIVE`. The member SHALL be excluded when they are deleted, have access level `Rejected`, have any `TeamMemberRole` on the team (with or without an end date), hold the PL Infra policy (`pl_infra_team_pl_internal`), or are not visible in the directory (`directoryVisibleMemberWhere`, which also excludes a `REJECTED` approval). A viewer SHALL count once; their `views` SHALL be the sum of the rows' views and their `lastViewedAt` the latest one. The viewers page and the F1 email SHALL use the same viewer set.

#### Scenario: A repeat viewer counts once

- **GIVEN** a member viewed team Acme on three days in the last 30 days, 2 views each
- **WHEN** Acme's viewers are read
- **THEN** the member is one viewer with `views = 6` and the latest `lastViewedAt`

#### Scenario: Excluded viewers

- **GIVEN** views of Acme by an Acme member, a former Acme member, a PL Infra member, a deleted member and a member whose approval is `REJECTED`
- **WHEN** Acme's viewers are read
- **THEN** none of them is a viewer

#### Scenario: Outside the window

- **GIVEN** a member whose only view of Acme is 30 UTC days before today
- **WHEN** Acme's viewers are read
- **THEN** the member is not a viewer

### Requirement: TV-2. Investors and the role mix

A viewer SHALL be an investor when they match the member directory's "Show all Investors" filter. Each viewer SHALL get one category, first match wins: `investor`; `founder` when any of their team roles has a title or a role tag containing "founder" (case-insensitive); else a category from the title of their primary team role (the `mainTeam` role, else the oldest): `designer`, `engineer`, `product`, `operations` by the design's mapping table, else `other`. The role mix SHALL list only categories with viewers, by count descending, then in the order investor, founder, engineer, designer, product, operations, other. The label SHALL read like "1 investor · 2 founders · 1 in product" and be `''` with no viewers. The email and the API SHALL use the same label function.

#### Scenario: One of each

- **GIVEN** Acme's viewers are a directory investor, a "Co-Founder & CEO" and a "Protocol Engineer"
- **WHEN** the role mix is built
- **THEN** it is investor 1, founder 1, engineer 1 and the label is "1 investor · 1 founder · 1 engineer"

#### Scenario: An investor who is also a founder

- **GIVEN** a viewer who matches the investor filter and has the title "Founder"
- **WHEN** the role mix is built
- **THEN** the viewer counts as an investor only

### Requirement: TV-3. Missing fields of a team profile

The missing fields SHALL be, in this order and only when empty: `focusAreas` when the team has no focus area; `events` when the team has no upcoming event by the rule of `GET v1/teams/:uid/events`; `deals` when the team has no `ACTIVE` deal as vendor and no `OPEN` deal submission as vendor or author team.

#### Scenario: Nothing missing

- **GIVEN** Acme has a focus area, a current member going to an upcoming event, and an active deal
- **WHEN** Acme's missing fields are read
- **THEN** the list is empty

#### Scenario: A deal waiting for review

- **GIVEN** Acme has no active deal and one `OPEN` deal submission for Acme
- **WHEN** Acme's missing fields are read
- **THEN** `deals` is not in the list

### Requirement: TV-4. The viewers page API

`GET v1/teams/:uid/viewers` SHALL require a session (401 without one) and SHALL not be cached. It SHALL answer 404 while `TEAM_VIEWERS_PAGE_ENABLED` is not `true`, and for an unknown or `INACTIVE` team. It SHALL answer 403 unless the caller is a team lead of that team or a directory admin. Otherwise it SHALL answer 200 with `team` (`uid`, `name`, `logoUrl`), `windowDays: 30`, `total`, `roleMix`, `roleMixLabel` (the email's label), `viewers` (`memberUid`, `name`, `imageUrl`, `roleTitle`, `teamName` of the primary role, `isInvestor`, `views`, `lastViewedAt` ISO) sorted by `lastViewedAt` descending, and `missing`.

#### Scenario: A team lead opens the page

- **GIVEN** the page flag is on and Acme has 3 viewers
- **WHEN** an Acme team lead calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 200 with `total = 3`, the three viewers by name, latest view first, and the `roleMixLabel` the email would show

#### Scenario: Not a lead

- **GIVEN** the page flag is on
- **WHEN** a member of Acme who is not a lead, and not a directory admin, calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 403

#### Scenario: Page flag off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is unset
- **WHEN** an Acme team lead calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 404

### Requirement: TV-5. Who gets F1

F1 SHALL go to the team leads (a `teamLead` role with no end date or a future one, not deleted, not `Rejected`) of each non-`INACTIVE` team with 3 or more viewers, through `ActivationEmailService.send` with kind `team-viewers`, `profilePrompt: true` and the team's uid. When `ACTIVATION_F1_TEAM_UIDS` is set, only those teams SHALL be considered. When `ACTIVATION_F1_INACTIVE_DAYS` is a positive number N, only leads not seen in the last N days SHALL be picked and the send SHALL skip a lead seen since; when it is unset, every lead SHALL be picked and no came-back check SHALL apply. It SHALL NOT be set until `lastSeenAt` has been collected for at least N days. A lead SHALL get at most one F1 per run: their teams are tried from most to fewest viewers, and the next team is tried only when the send skipped the previous one with `profile-updated`.

#### Scenario: Two viewers

- **GIVEN** Acme has 2 viewers in the last 30 days
- **WHEN** F1 runs
- **THEN** no Acme lead gets F1

#### Scenario: Three viewers

- **GIVEN** Acme has 3 viewers and one team lead
- **WHEN** F1 runs with sending on
- **THEN** the lead gets F1 about Acme

#### Scenario: A lead of two qualifying teams

- **GIVEN** a member leads Acme (5 viewers) and Beta (3 viewers), and Acme's profile was updated 10 days ago
- **WHEN** F1 runs
- **THEN** the Acme send is skipped with `profile-updated` and the member gets F1 about Beta

#### Scenario: Only inactive leads

- **GIVEN** `ACTIVATION_F1_INACTIVE_DAYS=30` and Acme's lead used LabOS yesterday
- **WHEN** F1 runs
- **THEN** the lead does not get F1

### Requirement: TV-6. The F1 email

The subject SHALL be "{N} people viewed {Team} this month". The preheader SHALL be "One of them is an investor. Make sure what they see is current." for one investor, "{X} of them are investors. Make sure what they see is current." for more, and "Make sure what they see is current." for none. The body SHALL have, in order: the label "Your team this month"; "Hi {first name},"; "{N} people viewed {Team}’s profile this month, and one of them is an investor. Make sure what they see is up to date: company description, events you’re going to, and any deal for network teams." with the investor clause dropped when there is no investor; the card "{N} viewers this month" with the role mix label; the card "Missing from your team profile" with only the missing fields ("Focus areas · Events · Deals"), absent when none is missing; the words "events" and "deal" in the paragraph link to `/events/all` and `/deals`; the button "Keep your team profile up to date" to `/teams/{uid}?edit=profile`; the link "See who viewed {Team}" to `/teams/{uid}/viewers` and the note "Who they are is on LabOS, not in this email.", both only while `TEAM_VIEWERS_PAGE_ENABLED` is `true`; then the shared activation footer. Every link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=f1`. The email SHALL name no viewer.

#### Scenario: Acme with one investor and nothing filled in

- **GIVEN** Acme has 3 viewers, one an investor, and no focus areas, events or deals
- **WHEN** its lead's F1 is rendered
- **THEN** the email has "3 viewers this month", the role mix, "Focus areas · Events · Deals", and "one of them is an investor" in the body and the preheader

#### Scenario: No investor

- **GIVEN** none of Acme's viewers is an investor
- **WHEN** F1 is rendered
- **THEN** neither the body nor the preheader mentions an investor

#### Scenario: Nothing missing

- **GIVEN** Acme has focus areas, an upcoming event and a deal
- **WHEN** F1 is rendered
- **THEN** there is no "Missing from your team profile" card

#### Scenario: Page not released

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is unset
- **WHEN** F1 is rendered
- **THEN** there is no "See who viewed" link and no "Who they are is on LabOS" note

### Requirement: TV-7. F1 schedule and on-demand run

F1 SHALL run from a cron (`ACTIVATION_F1_CRON`, default Monday 09:00 UTC) only when `ACTIVATION_F1_ENABLED` is `true`. `POST v1/service/activation-emails/team-viewers/run` (service auth) SHALL run F1 for 1 to 20 given teams, ignoring `ACTIVATION_F1_ENABLED` and `ACTIVATION_F1_TEAM_UIDS` and keeping every send rule. With `renderOnly: true` it SHALL send and record nothing and return each team's rendered email. The rendered email's Unsubscribe link SHALL carry a real stop token for the lead it is rendered for (the placeholder `preview` only when the team has no lead or no token secret is set). A bad body SHALL get 400.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_F1_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no team is read and no email is sent

#### Scenario: QA preview

- **WHEN** the service route is called with Acme's uid and `renderOnly: true`
- **THEN** the response has Acme's counts, role mix, missing fields and the rendered subject, preheader, HTML and text, and no `ActivationEmailSend` row is written
- **AND** its Unsubscribe link opens the stop page with a token that stops that lead's activation emails
