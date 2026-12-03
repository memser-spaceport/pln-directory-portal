# Design

## Context

- `Team.status` (`ACTIVE` | `INACTIVE`) already means "deleted" (LAB-3192). The rules that hide `INACTIVE` teams are in place for non-admins: team lists and `teams-search` (`resolveTeamStatusFilter`), global search and autocomplete (`SearchService.removeDeletedTeams`), member profiles, the team page (`enforceDeletedTeamHidden`, so admins can still open it), the job board (LAB-3322), the crawl index, intro requests, LabOS agent mentions and MCP `search_teams` (through `searchTeams`, whose default is `ACTIVE`).
- One gap remains: `husky/tools/teams.tool.ts` (`getTeams`, used by AI Search) builds its `where` with no status filter.
- Affinity data lives in `AffinityCompany`. It is upserted by `POST /v1/service/affinity/ingest`, which pl-data-enrichment pushes on its own schedule. It has an optional 1:1 `teamUid` link. The fields that can signal closure are `dealStatus`, `tags`, `exitDate`, `lastContactAt`, `pulledAt` and `kpiListStatus`.
- Back-office already edits `Team.status` through `PATCH /v1/admin/teams/:uid/full`. It has a review-style page at `/teams/data-quality` that calls `/v1/admin/teams/*` behind `AdminAuthGuard`.
- Existing jobs follow one pattern: `@Cron(env || default)`, gated by an `*_JOB_ENABLED` flag, with `pg_advisory_xact_lock(hashtext(key))` for running on several instances (see `member-interest-profile.service.ts`).

## Goals / Non-Goals

**Goals:**
- A durable candidate record with the evidence it was flagged on. The record outlives the Affinity row changing.
- One write path for confirming a closure, which reuses `INACTIVE` so no hide rule needs changing.
- Signal rules the PO can tune per env without a deploy.

**Non-Goals:**
- No automatic status change, ever.
- No reopen flow beyond today's back-office status edit. An admin who sets an `INACTIVE` team back to `ACTIVE` there reopens it.
- No other evidence source (LinkedIn, website checks, news). The candidate's `signals` shape leaves room for one later.
- No member notification and no v2 UI.

## Decisions

### D1. Separate `TeamClosureCandidate` table, not columns on `Team`
Columns: `uid`, `teamUid` (FK to Team, cascade), `affinityCompanyUid`, `state` (`OPEN` | `CONFIRMED` | `DISMISSED`), `signals` Json (matched rules, for example `[{ type: 'keyword', field: 'dealStatus', value: 'Dead', keyword: 'dead' }]`), `evidence` Json (snapshot of `dealStatus`, `tags`, `exitDate`, `lastContactAt`, `kpiListStatus`, `pulledAt`, Affinity org id and name), `evidenceHash` (sha256 of the normalized matched signals), `detectedAt`, `reviewedAt`, `reviewedByEmail`, `reviewNote`. Indexes: `(state)`, `(teamUid)`, and a partial unique index on `teamUid WHERE state = 'OPEN'` (raw SQL in the migration) so a team has at most one open candidate.
- *Why*: the evidence must stay as it was when flagged (AC2), dismissals must be remembered, and review history is an audit trail. Columns on `Team` would hold only the latest state.
- *Alternative*: a computed view over `AffinityCompany`, with no table. Rejected because it can't remember dismissals and the evidence would drift.

### D2. Detection rules
A linked company matches when either is true:
(a) `dealStatus` contains a keyword (case-insensitive, whole-word match on a normalized string);
(b) any `tags` entry contains a keyword.
Default keywords: `dead`, `closed`, `shut down`, `shutdown`, `defunct`, `ceased`, `wound down`, `dissolved`, `inactive`. `inactive` matches Affinity's real closure status "Portfolio - Inactive" (on 42 companies in the dev copy, 24 of them linked to active teams). Affinity tags are industry labels, so in practice the deal status carries the signal. The `TEAM_CLOSURE_KEYWORDS` env (comma-separated) overrides them. `exitDate`, `lastContactAt` and `pulledAt` are evidence only, never triggers. A stale CRM contact is weak evidence and would flood the queue.
- The exit date marks the end of PL's investment, not a closure. In the dev copy, 15 active linked teams have one: 9 are "Portfolio - Inactive" (already caught by `inactive`), 5 are "Portfolio - Acq." (acquired, may still operate) and 1 is "Tracking". QA on the feature env flagged the acquired ones as a risk of hiding a team that did not close, so the exit date stays on the card as evidence only.
- Only teams with `status = ACTIVE` and a linked `AffinityCompany` (`teamUid` not null) are considered.

### D3. Dedup and re-flag through `evidenceHash`
For each matching team, a run:
- skips the team if it already has an `OPEN` candidate (that candidate's evidence is refreshed if the hash changed);
- skips it if its latest reviewed candidate (`DISMISSED`, or `CONFIRMED` for a team an admin later set back to Active) has the same `evidenceHash`;
- otherwise creates an `OPEN` candidate.

A team with a `CONFIRMED` candidate is normally `INACTIVE`, so the status filter skips it. The hash covers only the matched signals (keyword, field, value), not timestamps. A newer `pulledAt` alone therefore does not re-flag a dismissed team.

### D4. Confirm reuses `INACTIVE` and leaves access level alone
Confirm runs in one transaction. It checks the candidate is `OPEN` (otherwise 409), then sets `team.status = INACTIVE` and marks the candidate `CONFIRMED` with the reviewer and time. After commit it calls `cacheService.reset({ service: 'teams' })`.
- *Why not `softDeleteTeam`*: that also sets `accessLevel = L0`, which means "deleted or never logged in". It would also lose the team's real access level if the closure is reversed. The status alone is what every hide rule checks.
- *Alternative*: a new `CLOSED` status. The user rejected it because it would mean editing every `INACTIVE` filter.

### D5. API shape (`AdminAuthGuard`)
- `GET /v1/admin/team-closure-candidates?state=OPEN|CONFIRMED|DISMISSED&page&pageSize` returns `{ items: [{ uid, state, signals, evidence, detectedAt, reviewedAt, reviewedByEmail, reviewNote, team: { uid, name, logoUrl, status } }], total }`.
- `POST /v1/admin/team-closure-candidates/:uid/confirm` returns the updated candidate.
- `POST /v1/admin/team-closure-candidates/:uid/dismiss` takes `{ note?: string (max 500) }`.
- `POST /v1/admin/team-closure-candidates/run` triggers a run now, for env checks and the first prod pass. It ignores the enable flag and still takes the lock.
- The routes go in a new `TeamClosureReviewController` under its own prefix `v1/admin/team-closure-candidates`. Under `v1/admin/teams/`, `AdminTeamsController`'s `GET :uid` captured the list route (seen in the local run), and Nest doesn't register routes in the order of the AppModule `imports` array. POSTs without a body need `Content-Type: application/json` (the repo's `ContentTypeMiddleware` answers 415). Bodies are validated with `ZodValidationPipe` from `@abitia/zod-dto`.
- The reviewer email comes from `request.user` (JWT payload set by `AdminAuthGuard`).

### D6. Job
`TeamClosureReviewJob` runs `@Cron(process.env.TEAM_CLOSURE_REVIEW_CRON || '0 6 * * 1')` (Mondays 06:00 UTC, after the weekend Affinity pulls). It returns at once unless `TEAM_CLOSURE_REVIEW_JOB_ENABLED === 'true'`. The service wraps a run in `pg_advisory_xact_lock(hashtext('team-closure-review'))`. Candidate count is small (hundreds of linked companies), so one query selects all matching companies and the rules run in TypeScript. That also allows whole-word keyword matching that Prisma `contains` can't express.

### D7. AI Search filter
Add `status: { not: TeamStatus.INACTIVE }` to `TeamsTool`'s `where`, for every caller. AI Search is "active search", and admins open closed teams by direct link or through the back-office.

### D8. Back-office page
`pages/teams/closure-review.tsx` is modelled on `data-quality.tsx`: `ApprovalLayout`, a state filter (Open by default), and a table with logo, name, matched signals as chips, deal status, tags, exit date, last contact, pulled at and detected at. Each row has a link to the team in LabOS and two actions: Confirm closure (with a confirm dialog) and Dismiss (with an optional note). It fetches through a new `hooks/teams/useTeamClosureCandidates.ts`. Add a "Closure review" link to `TeamsMenu`.

## Risks / Trade-offs

- [The default keywords don't match the real Affinity vocabulary, so the queue is empty or noisy] → Before enabling the job on prod, profile `SELECT "dealStatus", count(*)` and the distinct `tags` (pln-pg, read-only), set `TEAM_CLOSURE_KEYWORDS`, and run once through `/run` to inspect the queue.
- [Affinity link coverage is partial, so closed but unlinked teams are never flagged] → Accepted, and stated in the proposal. Later sources can add rows with other `signals` types.
- [An admin confirms by mistake] → It is reversible: set the team back to Active on the back-office teams page. The candidate stays `CONFIRMED` as history. The back-office confirm dialog names the team.
- [Confirmed closures are mixed with deletions under one status] → The candidate table records why a team became `INACTIVE`. Deleted teams also have `accessLevel = L0`, closed teams don't.
- [Re-flag churn if the ingest rewrites tags in a different order] → The hash normalizes (lowercases, sorts, dedups) the matched values.

## Migration Plan

1. Deploy web-api with the migration. The job is off by default in every env.
2. Deploy back-office with the new page.
3. Dev: enable the flag (pl-infra-pipeline config), call `/run`, check the queue, and confirm and dismiss one team each.
4. Prod: profile the Affinity values, set the keywords, call `/run` once, and hand the queue to the reviewer. Turn the weekly flag on once the PO names a reviewer.

Rollback: turn the flag off. The table is additive, and confirmed teams can be reactivated individually in back-office.

## Open Questions

- Who the reviewer is, and whether they want a notification when new candidates appear. Neither changes the API, and a later Task could add a digest.
- The final keyword list and interval. Both are config-only, set once the PO decides.
