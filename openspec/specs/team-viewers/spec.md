# team-viewers Specification

## Purpose

F1 "Who viewed your team" (LAB-3504): which members count as viewers of a team, the viewers page API for the team's members and directory admins, and the F1 email to the current team leads built on the same viewers.

## Requirements

### Requirement: TV-1. Who counts as a viewer of a team

A viewer of a team SHALL be a member with at least one `TeamPageViewDay` row for the team in the last 60 UTC days, today included (`TEAM_VIEWERS_WINDOW_DAYS`). A row counts a team profile page, a team subpage, a job opening of that team, or an opened team news item. Older `TeamPageViewDay` rows stay stored and are not read. The team SHALL exist and not be `INACTIVE`. The member SHALL be excluded when they are deleted, have access level `Rejected`, have any `TeamMemberRole` on the team (lead or not, with or without an end date), are a directory admin (`directoryAdminMemberWhere`: the `DIRECTORYADMIN` member role, or the `directory.admin.full` permission held directly, through a policy or through an active role assignment, as `isDirectoryAdmin` reads it), or are not visible in the directory (`directoryVisibleMemberWhere`, which also excludes a `REJECTED` approval). A PL Infra member SHALL count. A viewer SHALL count once; their `views` SHALL be the sum of the rows' views and their `lastViewedAt` the latest one. Visitors who were not signed in (LAB-3554, `TeamPageAnonViewDay`) SHALL also count (LAB-3556): distinct `visitorHash` values with a row for the team in the same window, on a team that is not `INACTIVE`, aggregated into one `outsideNetwork` count with the latest `lastViewedAt`. They have no name or role, so they are never a row of the list. The viewers page and the F1 email (the count, the role mix, the investor count and the list) SHALL use the same viewer set, and the count SHALL be the signed-in viewers plus `outsideNetwork.count`. With no such visitor, everything SHALL read as before.

#### Scenario: A repeat viewer counts once

- **GIVEN** a member viewed team Acme on three days in the last 60 days, 2 views each
- **WHEN** Acme's viewers are read
- **THEN** the member is one viewer with `views = 6` and the latest `lastViewedAt`

#### Scenario: Visitors who were not signed in

- **GIVEN** Acme has 3 signed-in viewers, and 2 signed-out visitors viewed it in the last 60 days, one of them on two days
- **WHEN** Acme's viewers are read
- **THEN** the count is 5, `outsideNetwork.count` is 2, and the list has the 3 signed-in viewers only

#### Scenario: Excluded viewers

- **GIVEN** views of Acme by an Acme member, a former Acme member, a deleted member and a member whose approval is `REJECTED`
- **WHEN** Acme's viewers are read
- **THEN** none of them is a viewer

#### Scenario: Same-team members and admins add nothing

- **GIVEN** Acme was viewed by an Acme lead, another Acme member, a directory admin and two other members
- **WHEN** Acme's viewers are read
- **THEN** Acme has 2 viewers, and the role mix and the investor count count only those 2

#### Scenario: Outside the window

- **GIVEN** a member whose only view of Acme is 60 UTC days before today
- **WHEN** Acme's viewers are read
- **THEN** the member is not a viewer

### Requirement: TV-2. Investors and the role mix

A viewer SHALL be an investor when they match the member directory's "Show all Investors" filter. Each viewer SHALL get one category, first match wins: `investor`; `founder` when any of their team roles has a title or a role tag containing "founder" (case-insensitive); else a category from the title of their primary team role (the `mainTeam` role, else the oldest): `designer`, `engineer`, `product`, `operations` by the design's mapping table, else `other`. The role mix SHALL list only categories with viewers, by count descending, then in the order investor, founder, engineer, designer, product, operations, other. The label SHALL read like "1 investor · 2 founders · 1 in product" and be `''` with no viewers. A signed-in viewer with no known role SHALL stay "1 other" (unlike M1). Visitors who were not signed in SHALL add the part "{V} outside the network" at the end of the label ("1 investor · 1 other · 12 outside the network"; "3 outside the network" when no member viewed), and are not part of the role mix (LAB-3556). The email and the API SHALL use the same label function.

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

`GET v1/teams/:uid/viewers` SHALL require a session (401 without one) and SHALL not be cached. It SHALL answer 404 while `TEAM_VIEWERS_PAGE_ENABLED` is `false` in any letter case (the page is on when the variable is unset), and for an unknown or `INACTIVE` team. It SHALL answer 403 ("Only the team members and directory admins can see who viewed this team") unless the caller is a directory admin or a current member of that team: any `TeamMemberRole` on the team, lead or not, with no end date or one in the future (`currentTeamMemberRoleWhere`). Otherwise it SHALL answer 200 with `team` (`uid`, `name`, `logoUrl`), `windowDays: 60`, `total` (distinct viewers, signed-in or not), `outsideNetwork` (`count` and the latest `lastViewedAt`, null when 0; LAB-3556), `roleMix`, `roleMixLabel` (the email's label), `viewers` (`memberUid`, `name`, `imageUrl`, `roleTitle`, `teamName` of the primary role, `isInvestor`, `views`, `lastViewedAt` ISO) sorted by `lastViewedAt` descending, and `missing`.

#### Scenario: A team lead opens the page

- **GIVEN** the page flag is on and Acme has 3 viewers
- **WHEN** an Acme team lead calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 200 with `total = 3`, the three viewers by name, latest view first, and the `roleMixLabel` the email would show

#### Scenario: A team member who is not a lead

- **GIVEN** the page flag is on
- **WHEN** a current Acme member who is not a lead calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 200 with the named viewers

#### Scenario: Not on the team

- **GIVEN** the page flag is on
- **WHEN** a member who has no current role on Acme, and is not a directory admin, calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 403

#### Scenario: A directory admin

- **GIVEN** the page flag is on
- **WHEN** a directory admin with no role on Acme calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 200

#### Scenario: Page flag off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false`
- **WHEN** an Acme team lead calls `GET v1/teams/<acme uid>/viewers`
- **THEN** the response is 404

### Requirement: TV-5. Who gets F1

F1 SHALL go only to the current team leads (a `teamLead` role with no end date or a future one; a member who is not deleted, not access level `Rejected` and not approval `REJECTED`) of each non-`INACTIVE` team with 4 or more viewers (`F1_MIN_VIEWERS`) of whom at least 1 is signed in (`F1_MIN_SIGNED_IN_VIEWERS`); visitors who were not signed in count toward the 4 only up to 2 (`F1_MAX_VISITORS_TOWARD_MIN`), because a new cookie id is a new visitor and is cheap to fake (LAB-3556), so today a team needs at least 2 signed-in viewers. The email, the page and the run report still show the true counts. A team with only visitors, or with fewer than 4 viewers after the cap, SHALL get status `too-few-viewers`. F1 SHALL go through `ActivationEmailService.send` with kind `team-viewers`, `profilePrompt: false` and the team's uid. A recent update of the lead's profile or of the team profile SHALL NOT skip F1. The came-back check and the opt-out still apply. F1 SHALL also wait for the 7-day gap after any activation email to the lead (LAB-3566): a lead who got J3, M1 or F1 on today's UTC date or the 6 UTC dates before it SHALL be skipped with reason `cap`. The same team SHALL get F1 again only after 14 days (`F1_REPEAT_DAYS`). A send about another team SHALL NOT block F1. When `ACTIVATION_F1_TEAM_UIDS` is set, only those teams SHALL be considered. When `ACTIVATION_F1_INACTIVE_DAYS` is a positive number N, only leads not seen in the last N days SHALL be picked and the send SHALL skip a lead seen since; when it is unset, every lead SHALL be picked and no came-back check SHALL apply. It SHALL NOT be set until `lastSeenAt` has been collected for at least N days. A lead SHALL get at most one F1 per run, about their team with the most viewers, visitors who were not signed in counted only up to 2 as in the guard (ties by team name). When that team was already emailed in the last 14 days, the next team SHALL be tried. When the send itself is skipped, no other team SHALL be tried.

#### Scenario: Three viewers

- **GIVEN** Acme has 3 viewers in the last 60 days
- **WHEN** F1 runs
- **THEN** no Acme lead gets F1

#### Scenario: Visitors complete the minimum

- **GIVEN** Acme has 2 signed-in viewers and 2 visitors who were not signed in; Beta has 1 signed-in viewer and 40 visitors
- **WHEN** F1 runs
- **THEN** Acme's leads get F1 with 4 viewers, and no Beta lead gets F1 (1 + 2 counted is under 4); the report shows Beta with 41 viewers

#### Scenario: The same team inside 14 days

- **GIVEN** Acme has 4 viewers and a lead of Acme got F1 about Acme 10 days ago
- **WHEN** F1 runs
- **THEN** that lead does not get F1 about Acme

#### Scenario: Another team inside 14 days

- **GIVEN** a member leads Acme (7 viewers) and Beta (5 viewers), and got F1 about Acme 10 days ago
- **WHEN** F1 runs
- **THEN** the member gets F1 about Beta

#### Scenario: Five viewers

- **GIVEN** Acme has 5 viewers and one team lead
- **WHEN** F1 runs with sending on
- **THEN** the lead gets F1 about Acme

#### Scenario: A lead of two qualifying teams

- **GIVEN** a member leads Acme (7 viewers) and Beta (5 viewers)
- **WHEN** F1 runs
- **THEN** the member gets F1 about Acme only

#### Scenario: A team profile updated yesterday

- **GIVEN** Acme has 5 viewers and its lead updated the team profile yesterday
- **WHEN** F1 runs with sending on
- **THEN** the lead gets F1 about Acme

#### Scenario: Not a current lead of an active team

- **GIVEN** Acme and the `INACTIVE` team Old each have 5 viewers; Acme has a non-lead member and a lead whose lead role ended last month
- **WHEN** F1 runs
- **THEN** none of them gets F1, and no lead of Old gets F1

#### Scenario: Only inactive leads

- **GIVEN** `ACTIVATION_F1_INACTIVE_DAYS=30` and Acme's lead used LabOS yesterday
- **WHEN** F1 runs
- **THEN** the lead does not get F1

#### Scenario: M1 two days ago

- **GIVEN** Acme has 5 viewers and its lead got M1 two days ago
- **WHEN** F1 runs with sending on
- **THEN** the lead is skipped with reason `cap`, and no other team of that lead is tried in this run

### Requirement: TV-6. The F1 email

The subject SHALL be "{N} people viewed {Team} in the last 2 weeks". The email SHALL keep that wording (`TEAM_VIEWERS_WINDOW_PHRASE`). It SHALL NOT name the 60-day count window. The preheader SHALL be "One of them is an investor. Make sure what they see is current." for one investor, "{X} of them are investors. Make sure what they see is current." for more, and "Make sure what they see is current." for none. The body SHALL have, in order: "Hi {first name},"; "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date: company description, events you’re going to, and any deals, like discounts on your product, for network teams." (no investor clause: the role mix card carries the investor count); when some viewers were not signed in, that sentence starts with "{M} members and {V} visitors outside the network viewed" instead of "{N} people viewed" (singular "1 member" and "1 visitor", the members part left out when M is 0; LAB-3556), while the subject and the card keep N, the true count; the card "{N} viewers in the last 2 weeks" with the role mix label; the card "Missing from your team profile" with only the missing fields ("Focus areas · Events · Deals"), absent when none is missing; "events" in the paragraph links to the Events section of the team profile, `/teams/{uid}?<UTM>#events` (the query before the hash), and "deals" links to `/deals`; the button "Keep your team profile up to date" to the team page `/teams/{uid}` (no edit mode, so the member picks the section to edit); 8px under it, unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`, the outlined button "See who viewed {Team}" to `/teams/{uid}/viewers` (white fill, 1px `#1b4dff` border, 8px radius, `#1b4dff` text; the two buttons form one column as wide as the wider one, full width on a phone; Figma 13367:2144); 12px under the buttons, the secondary link "Post team updates" to `/teams/{uid}?post=news`, always shown; the text version has the same lines in the same order; then the shared activation footer. Every link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=f1`. The email SHALL name no viewer.

#### Scenario: Acme with one investor and nothing filled in

- **GIVEN** Acme has 5 viewers, one an investor, and no focus areas, events or deals
- **WHEN** its lead's F1 is rendered
- **THEN** the subject "5 people viewed Acme in the last 2 weeks", "5 viewers in the last 2 weeks", the role mix, "Focus areas · Events · Deals", and "one of them is an investor" in the preheader only

#### Scenario: Visitors outside the network

- **GIVEN** Acme has 5 signed-in viewers and 2 visitors who were not signed in
- **WHEN** its lead's F1 is rendered
- **THEN** the subject is "7 people viewed Acme in the last 2 weeks", the intro starts "5 members and 2 visitors outside the network viewed Acme’s profile", and the card reads "7 viewers in the last 2 weeks" with the label ending "2 outside the network"

#### Scenario: No investor

- **GIVEN** none of Acme's viewers is an investor
- **WHEN** F1 is rendered
- **THEN** neither the body nor the preheader mentions an investor

#### Scenario: Nothing missing

- **GIVEN** Acme has focus areas, an upcoming event and a deal
- **WHEN** F1 is rendered
- **THEN** there is no "Missing from your team profile" card

#### Scenario: Events and Post team updates links

- **GIVEN** Acme qualifies for F1
- **WHEN** its lead's F1 is rendered
- **THEN** "events" opens `/teams/<acme uid>?utm_source=activation_email&utm_medium=email&utm_campaign=f1#events`, "See who viewed Acme" is an outlined button under the primary one, "Post team updates" is a link under both buttons and opens `/teams/<acme uid>?post=news&utm_source=activation_email&utm_medium=email&utm_campaign=f1`, the text version has the same links, and no viewer is named

#### Scenario: Page not released

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false`
- **WHEN** F1 is rendered
- **THEN** there is no "See who viewed" button; the primary button and "Post team updates" stay

### Requirement: TV-7. F1 schedule and on-demand run

F1 SHALL run from a cron (`ACTIVATION_F1_CRON`, default Monday 09:00 US Eastern, `America/New_York`) only when `ACTIVATION_F1_ENABLED` is `true` in any letter case. `POST v1/service/activation-emails/team-viewers/run` (service auth) SHALL run F1 for 1 to 20 given teams, ignoring `ACTIVATION_F1_ENABLED` and `ACTIVATION_F1_TEAM_UIDS` and keeping every send rule. It SHALL report each team's status, viewer count (with `outsideNetworkCount`, the part of it that was not signed in; LAB-3556), investor count, role mix, missing fields and recipient results. With `renderOnly: true` it SHALL send and record nothing and return each team's rendered email. The rendered email's Unsubscribe link SHALL carry a real stop token for the lead it is rendered for (the placeholder `preview` only when the team has no lead or no token secret is set). A bad body SHALL get 400.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_F1_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no team is read and no email is sent

#### Scenario: QA preview

- **WHEN** the service route is called with Acme's uid and `renderOnly: true`
- **THEN** the response has Acme's counts, role mix, missing fields and the rendered subject, preheader, HTML and text, and no `ActivationEmailSend` row is written
- **AND** its Unsubscribe link opens the stop page with a token that stops that lead's activation emails
