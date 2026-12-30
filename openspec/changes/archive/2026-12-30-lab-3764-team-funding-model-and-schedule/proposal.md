## Why

Team funding extract followed the global AI provider. The job also ran every day. The extract should use Claude Sonnet 5.6, and the job should run once every two weeks.

## What Changes

- Pin team-funding extract to `claude-sonnet-5-6` on Anthropic.
- Run the cron at 03:00 UTC on the 1st and 15th.
- Re-check a team only after 14 days.

## Capabilities

### Modified Capabilities

- `team-funding`: extract model and job schedule.

## Impact

- `apps/web-api/src/team-funding/`
- `openspec/specs/team-funding/spec.md`
