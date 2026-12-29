## Why

Team leads want help with the team's profile, members, events and jobs without giving away the applicants (LAB-3814).

## What Changes

- A third role on a team, Team Admin: `TeamMemberRole.teamAdmin`, `adminTeams` in the user info.
- One list of what each role opens, used by the team page, jobs, event attendance, the MCP tools and the LabOS agent.
- One rule of who may change a role. Only a Team Lead of the team or a Directory Admin gives Team Admin and Team Lead.
- A Team Admin cannot change where job applications are sent.

Not changed: who is a lead, what a lead may do, requests to become a Team Admin (LAB-3815), the frontend.

## Capabilities

### New Capabilities

- `team-roles`

### Modified Capabilities

- `job-submissions`: JS-2 to JS-5.
- `profile-events`: who sets the team's attendance.
- `mcp-scopes`: `update_team`, `update_team_fund_profile`, `update_team_roster`.
- `labos-agent`: team cards and the page of an `L0` team.

## Impact

- `apps/web-api/src/team-roles/` (new), `teams`, `members`, `auth`, `job-openings`, `pl-events`, `mcp`, `labos-agent`
- Migration: one column with a constant default and one CHECK.
