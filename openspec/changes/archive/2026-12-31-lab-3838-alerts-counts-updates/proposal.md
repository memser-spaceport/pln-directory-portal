# Job alerts, team filter counts and read updates (LAB-3838)

## Why

- A job alert with a short seniority label ("Senior") matches no role, because roles have "Senior (L4)".
- The Teams page shows a number next to each filter option that includes inactive teams, which the list leaves out.
- The updates page can ask for unread updates only, and its search sees only the loaded ones.

## What Changes

- A short seniority label is read as the board's value: in alerts, in the board's filter and in its facet.
- Roles that an alert gets only through the other form of its level go back 14 days at most.
- The filter options and the priorities count the teams of the list, by the list's own rule.
- `GET /v1/push-notifications` accepts `readOnly` and `search`, and answers with `applied`.

## Impact

- Specs: `job-alerts` (new), `job-board-filters`, `team-search`, `push-notification-reads`.
- No migration and no new setting. The backend goes to production before the frontend that uses the new parameters.
