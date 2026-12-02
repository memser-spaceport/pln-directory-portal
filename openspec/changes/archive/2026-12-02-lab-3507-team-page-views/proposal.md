# Proposal

## Why

F1 (LAB-3504) shows a team which members viewed its page. The API stores no team page views today (LAB-3507). This change starts recording them and backfills the last 30 days from PostHog.

## What Changes

- New `POST /v1/teams/:uid/views` (member session, no body, 204): one view of the team by the session member. A repeat within 10 seconds of the last call adds no view.
- New table `TeamPageViewDay` (team, member, UTC day, views, last view). Additive migration `20261202130000_team_page_views` only.
- New one-off script `yarn api:backfill-team-page-views` (dry run unless `--apply`).
- Out of scope: reading the views, exclusions (own team, PL Infra, bots), UI.

## Capabilities

### New Capabilities

- `team-page-views`: record team profile page views per member and UTC day.

## Impact

- Code: `apps/web-api/src/teams/team-page-views.{controller,service}.ts`, `teams.module.ts`, `apps/web-api/src/scripts/backfill-team-page-views{,.util}.ts`, `package.json` script, `prisma/schema.prisma`, migration `20261202130000_team_page_views`.
- Guards: the existing `UserTokenValidation`, unchanged.
