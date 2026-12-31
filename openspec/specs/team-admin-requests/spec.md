# team-admin-requests Specification

## Purpose

How a member of a team asks for the Team Admin role (LAB-3815), who decides, and which emails are sent. What the role opens is in `team-roles`.

## Requirements

### Requirement: TAR-1. Who may ask

`POST /v1/teams/:uid/admin-requests` SHALL store a request of the signed-in member for the Team Admin role. The member SHALL be on the team now (no `endDate` that has passed) and approved (`APPROVED` or `VERIFIED`), else 403 with `reason` `NOT_ON_TEAM` or `NOT_APPROVED`. A Team Lead or Team Admin of the team and a Directory Admin SHALL get 409 `ALREADY_EDITS`. A member SHALL have at most one open request per team (a partial unique index checks this); another is 409 `ALREADY_ASKED`. Asking SHALL NOT change any role.

A member SHALL wait 24 hours after a decline before asking the same team again, and 24 hours from the time they asked when that request was closed. A member SHALL send at most 5 requests in 24 hours over all teams. Both are 429 `TOO_SOON`.

`GET /v1/teams/:uid/admin-requests/mine` SHALL give `canRequest`, the `reason` when they cannot, `nextRequestAt` with `TOO_SOON`, who reviews (`reviewedBy` and `reviewers`), and the member's latest `request`. An unknown or deleted team SHALL be 404.

`reviewedBy` SHALL be `TEAM_LEADS` when people of the team review, its leads or its Team Admins, and `DIRECTORY_ADMINS` when it has neither. `reviewers` SHALL give the `uid`, the `name` and the `role` (`lead` or `admin`) of each reviewer of the team, leads first, then by name. It SHALL be empty when Directory Admins review, and for someone who is not on the team.

#### Scenario: A member asks

- **GIVEN** an approved ordinary member of a team with two leads
- **WHEN** they ask
- **THEN** one open request is stored and their role is as before
- **AND** a second request is 409 `ALREADY_ASKED`

#### Scenario: Leaving and joining again

- **GIVEN** a member who asked, left the team and joined it again within 24 hours
- **WHEN** they ask
- **THEN** the response is 429 `TOO_SOON`

### Requirement: TAR-2. Who reviews

The current Team Leads and Team Admins of the team SHALL review its requests: one of the two marks, no `endDate` that has passed, approved and not deleted. Directory Admins SHALL review only while the team has nobody like that. Everyone else, leads and Team Admins of other teams included, SHALL get 403 on `GET /v1/teams/:uid/admin-requests`, `GET .../:requestUid` and `POST .../:requestUid/decision`. This SHALL NOT limit a Directory Admin who gives the role directly (`team-roles`, TR-3).

The list SHALL hold the open requests, oldest first, all of them: a team has at most one open request per member. One request SHALL be readable in any status. A reviewer SHALL see the member's name, photo, title on the team and `joinedAt`, and who decided. No response SHALL hold an email address.

#### Scenario: A team with a Team Admin and no lead

- **WHEN** a member of that team asks
- **THEN** `reviewedBy` is `TEAM_LEADS`, the Team Admin is in `reviewers` with `role` `admin` and can decide
- **AND** a Directory Admin gets 403 on the decision

#### Scenario: A team with no current lead and no Team Admin

- **GIVEN** a team with no Team Admin, whose only lead has left
- **WHEN** a member asks
- **THEN** `reviewedBy` is `DIRECTORY_ADMINS` and a Directory Admin can decide

### Requirement: TAR-3. A decision

`POST .../:requestUid/decision` with `approve` SHALL make the member a Team Admin in the same transaction. With `decline` it SHALL leave their role as it is. The first decision SHALL count; a later one is 409 `ALREADY_DECIDED`. The right to review SHALL be checked again after the lock on the team. A decision or a request SHALL NOT wait for the member's role or approval row while it holds the lock on the team: other saves lock them first and the team after. It SHALL start again until the row is free, for about 6 seconds, then 503.

#### Scenario: Two reviewers at once

- **WHEN** a lead approves and a Team Admin declines at the same time
- **THEN** one gets 200 and the other 409
- **AND** the role and the one email follow the first decision

### Requirement: TAR-4. When a request is closed

An open request SHALL count only while its member is an ordinary, approved, current member of the team. Otherwise it SHALL read as `CLOSED`, SHALL NOT be in the list, and a decision on it SHALL be 409 `REQUEST_CLOSED`. No email is sent for it.

When the member leaves the team, their role ends, they become a Team Lead or they lose approval, the database SHALL store `CLOSED` (triggers on `TeamMemberRole` and `MemberApproval`), whichever path made the change. The request SHALL stay closed when they come back. A save that deletes the member's rows and writes them again in one transaction SHALL NOT close it.

When a team save, the roster tool or a Directory Admin makes the member a Team Admin, the open request SHALL become `APPROVED` with that person as `decidedBy`, in the same transaction, and the member SHALL get the approval email once.

#### Scenario: A lead gives the role by hand

- **GIVEN** a member with an open request
- **WHEN** a lead makes them a Team Admin in the team form
- **THEN** the request is `APPROVED` by that lead

#### Scenario: The member leaves

- **WHEN** a member with an open request leaves the team
- **THEN** the request is closed, and joining again does not open it

#### Scenario: Approval comes back

- **GIVEN** a member with an open request whose approval becomes `REJECTED`
- **WHEN** they are approved again
- **THEN** the request is still closed, and they may ask again

### Requirement: TAR-5. Emails

Emails SHALL be sent only while `TEAM_ADMIN_REQUEST_EMAILS_ENABLED` is `true` in any letter case, and `IS_EMAIL_ENABLED` still applies. A new request SHALL be mailed to each reviewer on their own, with the reason they get it at the end (they are a team lead, a team admin, or a directory admin and the team has neither), an answer to the member who asked. An email SHALL NOT go to a deleted member or to an address marked inactive, and SHALL NOT go to the team's application addresses. Emails SHALL be sent after the commit, and a failed email SHALL change nothing.

The email to a reviewer SHALL show the member's name, title and, when it is known, since when they are on the team, because anyone can join a team. Its text SHALL be one sentence that says who asks to edit the page of which team, with the member's name linked to their profile and the team's name linked to the team page; the plain-text version SHALL give the two addresses below the sentence. What an approval opens is said on the page, beside the buttons, not in the email. Its button SHALL open `/teams/<uid>?accessRequest=<requestUid>`. No link SHALL decide or sign in. A member or team name and a title SHALL be one line without `://` or `www.`, so that a mail program does not make a link of them.

#### Scenario: The setting is off

- **WHEN** a member asks and a lead approves with the setting unset
- **THEN** the member is a Team Admin and no email is sent

#### Scenario: A reviewer gets the request

- **WHEN** Ada of the team Acme asks, and the emails are on
- **THEN** the reviewer reads "Ada is a member of the Acme team and is requesting access to edit the team profile page."
- **AND** "Ada" opens her profile, "Acme" the team page, and the button the request

### Requirement: TAR-6. Since when a member is on the team

`TeamMemberRole.joinedAt` SHALL be the time the row was added. It SHALL be null for rows older than the column and for rows from Airtable. A save that writes a member's rows again SHALL keep it. A client SHALL NOT be able to set it.

Only the request routes and the email to a reviewer SHALL return it. The field is `@ignore` in the Prisma schema, so no other read of members, teams, the user info, MCP or the LabOS agent has it.

#### Scenario: The back office edits an old member

- **GIVEN** a member with a null `joinedAt` on team T
- **WHEN** a Directory Admin saves their profile with T among the teams
- **THEN** `joinedAt` on T is still null
