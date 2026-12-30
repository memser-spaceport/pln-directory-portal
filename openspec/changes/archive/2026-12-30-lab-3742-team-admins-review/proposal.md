# Team Admins answer edit requests (LAB-3742)

## Why

A member who wants to edit the team page asks for the Team Admin role. A Team Admin works with the team every day and can answer as well as a lead.

## What Changes

- Team Admins review the requests of their team beside the leads. Directory Admins review only while the team has neither.
- A Team Admin can make an ordinary member, or a new person, a Team Admin by hand, when both of them are approved. Every other change of a role stays with the leads and Directory Admins.
- `reviewers` in `GET /v1/teams/:uid/admin-requests/mine` has a `role`, `lead` or `admin`.
- The end of the email about a new request says why each reviewer gets it.

## Impact

- Specs: `team-roles` (TR-3), `team-admin-requests` (TAR-1, TAR-2, TAR-3, TAR-5).
- No migration and no new setting. The backend goes to production before the frontend that offers the role to Team Admins.
