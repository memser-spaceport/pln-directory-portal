## Why

A team lead cannot save the team profile when the team has an investor profile. The team page sends the stored `investorProfile` with the rest of the team. `PUT /v1/teams/:uid` treats that as an investor-profile write, answers 403, and rolls back the whole save.

## What Changes

- Team edit writes `investorProfile` only for a Directory Admin or a member with `member.investor.manage`.
- Anyone else who sends the field keeps the stored investor profile. The rest of the request is saved.
- Team create still refuses `investorProfile` without that permission.
- Fund details still use `PATCH /v1/teams/:uid/profile-update`.

## Capabilities

### New Capabilities

- `team-investor-profile`: who writes a team's investor profile on create and edit.

## Impact

- `apps/web-api/src/teams/teams.service.ts`
- `apps/web-api/src/teams/team-investor-profile-write.spec.ts`
