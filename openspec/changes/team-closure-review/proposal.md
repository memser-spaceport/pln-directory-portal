# Proposal

## Why

Teams that have shut down still look active in LabOS. Nobody finds them except by chance, and an admin has to delete each one by hand (LAB-3393, Task LAB-3397). Affinity already records closure signals for linked portfolio companies, and the system already hides `INACTIVE` teams from non-admins. What is missing is the step between them: a list of teams that may have closed, with the evidence, for a human to confirm or dismiss. One search surface also still shows deleted teams. AI Search's teams tool does not filter on status.

## What Changes

- New closure-candidate review. A weekly job reads linked `AffinityCompany` rows and flags each team whose Affinity data shows a closure signal: a closure keyword in the deal status or tags. The exit date is shown as evidence but does not flag a team, because it also marks acquisitions. It stores the evidence it used. A flag never changes the team's status.
- New admin endpoints under `/v1/admin/team-closure-candidates`. Admins can list candidates with their evidence, confirm a closure, or dismiss a candidate.
- Confirming a closure sets the team's status to `INACTIVE`, the same status a deleted team has. Every existing hide rule then applies: lists, global search, autocomplete, member profiles, the team page (404 for non-admins), the job board and the crawl index. Admins can still open the team. The access level is not changed.
- A dismissed candidate is not flagged again unless its Affinity evidence changes.
- New back-office page `/teams/closure-review`. It lists open candidates with their Affinity evidence and has Confirm closure and Dismiss actions.
- AI Search's `getTeams` tool leaves out `INACTIVE` teams. This closes the last search surface that still returns deleted or closed teams.
- Closure keywords and the job schedule are env-configurable. The job is off unless its enable flag is set.

## Capabilities

### New Capabilities
- `team-closure-review`: Flagging teams that may have closed from Affinity evidence, the admin review queue, and confirming or dismissing a closure.

### Modified Capabilities
- `team-public-visibility`: The "Deleted teams are hidden" requirement now covers a team whose closure an admin confirmed, and AI Search's teams tool.

## Impact

- **Database**: new `TeamClosureCandidate` table and status enum (Prisma migration). `Team` and `AffinityCompany` columns are unchanged.
- **web-api**: new `team-closure-review` module (job, service, admin controller). `husky/tools/teams.tool.ts` gets a status filter. The module reuses `AdminAuthGuard` and the teams cache reset.
- **back-office**: one new page, a hook and a nav link under Teams.
- **Env**: `TEAM_CLOSURE_REVIEW_JOB_ENABLED`, `TEAM_CLOSURE_REVIEW_CRON` (default weekly) and `TEAM_CLOSURE_KEYWORDS` (default list in code). These go in the per-env config in pl-infra-pipeline.
- **Out of scope**: teams with no Affinity link (not flagged), evidence sources other than Affinity, notifying team members, and the v2 frontend (admins use back-office).
- **Unknowns**: the reviewer, evidence threshold and review interval are still TBD on the ticket. The configurable defaults let the PO tune them without a code change. Live Affinity `dealStatus` and tag values were not profiled (the DB tunnels were unavailable), so the default keywords must be checked against prod data before the job is enabled.
