## Why

A team's community affiliations, PL Portfolio included, are a status that Protocol Labs gives a team. Only Directory Admins should set or change them (LAB-3763, agreed on 2026-12-22).

## What Changes

- Creating a team: only a Directory Admin's `communityAffiliations` are saved. Anyone else's new team has none.
- Editing a team: only a Directory Admin changes them. For anyone else the stored affiliations stay, whether the request holds the field or not.
- The field is ignored for everyone else, not refused, so the team forms keep working.
- The MCP tool `update_team_communities` is for Directory Admins only, like `update_team_membership_sources`.
- An edit of a member's project contributions or experience, from the profile or the back office, saves that record's own columns only.

## Capabilities

### New Capabilities

- `team-community-affiliations`: who sets a team's community affiliations.

## Impact

- `apps/web-api/src/teams`: `team-affiliation-write.ts` (the one rule), `TeamsService.formatTeam` takes the signed-in member.
- `apps/web-api/src/mcp/mcp-directory-coverage-tools.ts`, `apps/web-api/src/members/members.service.ts`, `apps/web-api/src/member-experiences/member-experiences.service.ts`, `docs/MCP_SCOPES.md`.
- No schema change, no migration, no contract change. Stored affiliations are not changed.
