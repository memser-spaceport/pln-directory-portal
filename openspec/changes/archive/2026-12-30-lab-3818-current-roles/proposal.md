# A role counts while it is current (LAB-3818)

## Why

The Team Admin role counts only until its end date. The Team Lead role follows the same rule.

## What Changes

- A lead role with an `endDate` that has passed gives no rights on the team and no messages to its leads. `teamStanding` holds the rule, `currentTeamLeadRoleWhere` is its twin for queries, and `leadingTeams` comes from one helper.
- A lead or a Directory Admin can add someone whose role has ended again.
- A mark given to someone whose role has ended clears the end date: on a team save, for a demo day founder and in an investor upload. `leadMarksFor` holds what to write.
- The member context for AI apps gives `teamLead` by the same rule.

## Impact

- Specs: `team-roles` (TR-1, TR-3).
- No migration. A team whose leads have all ended has nobody who gets its applications, also when it has a `jobReferEmail` (only the Protocol Labs team gets applications there): it needs a current lead first.
