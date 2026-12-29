## Why

A member who wants to help with a team's page has to find a lead and ask outside LabOS (LAB-3815).

## What Changes

- An approved current member asks for Team Admin. The team's leads decide, or Directory Admins while there is no lead.
- Emails to the reviewers and the answer to the member, off by a setting. The decision is made on the page after sign-in.
- `TeamMemberRole.joinedAt`, so a reviewer sees since when the person is on the team.

Not changed: what a role opens, who may give it by hand. Not here: requests for Team Lead, Telegram, in-app notices, the frontend.

## Capabilities

### New Capabilities

- `team-admin-requests`

## Impact

- `apps/web-api/src/team-admin-requests/` (new), `team-roles`, `teams`, `admin`
- Migration: a table, and a nullable column whose default is set after it is added.
