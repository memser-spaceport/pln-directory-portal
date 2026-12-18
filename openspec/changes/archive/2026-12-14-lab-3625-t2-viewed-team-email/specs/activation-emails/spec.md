## ADDED Requirements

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

`POST v1/service/activation-emails/viewed-team/run` (service auth) SHALL run T2 for 1 to 20 given viewers, or with no `memberUids` for the cron's selection, ignoring `ACTIVATION_T2_ENABLED` and keeping every rule. It SHALL report one entry per viewer and team with the status (the first failing check: `unknown-member`, `rejected`, `not-approved`, `pl-infra`, `cannot-request-intro`, `no-view`, `team-member`, `requested-intro`, `viewed-recently`, `already-sent`, `not-picked`, or `ran`), the view days and the last view, and the send result. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of every pair. A bad body or one with an unknown key SHALL get 400.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_T2_ENABLED` is unset or `TRUE`
- **WHEN** the cron fires
- **THEN** nothing is read and no email is sent

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "memberUid": ["m1"] }`
- **THEN** it answers 400 and runs nothing

## MODIFIED Requirements

### Requirement: Seven-day gap between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, J3, M1, "Update your team", T2 and any later one), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); "Update your team" (LAB-3606) for the same member, whatever the team, only when none went out on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`); J3 (`J3_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. T2 (LAB-3625) SHALL go to the same member about the same team only once, ever (`teamUid` on the send row); a T2 about another team SHALL NOT block it. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, T2 Thursday, 09:00 UTC). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted.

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
