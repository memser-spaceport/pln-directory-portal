# Design

## Context

See proposal.md for the motivation. The relevant code today:

- `TeamActivityScorecardService.claim()` takes every `ACTIVE` team without an open Affinity candidate or a live lease, sorts by `checkedAt` (never checked first) and keeps `MAX_TEAMS_PER_RUN` (5,000). It does not read `accessLevel` or `priority`.
- `runClaimed()` settles alive teams (180/60/180/365/180-day windows in `ALIVE_SIGNAL_WINDOW_DAYS`), probes websites, and sorts AI-eligible teams by `aiTier` (1 new suspicion … 4 rescore), then the oldest `aiScoredAt`, then the uid. The cap is `TEAM_ACTIVITY_AI_MAX_PER_RUN` (500).
- `consecutiveWebsiteFailures` counts only `FAILURE_OUTCOMES` (DNS, connection, 404/410, 5xx). Any other outcome resets it to 0.
- `TeamClosureReviewService.routeActivityScore()` runs under the `team-closure-review` advisory lock. It does nothing for a team with an open Affinity candidate, dismisses on a low score, applies the 95%-with-strong-URL rule, and otherwise opens or refreshes a candidate, with the dismissal cooldown for admin decisions.
- `runReview()` is one Affinity pass in a single transaction under the same lock (scheduled weekly, or `POST /v1/admin/team-closure-candidates/run`).
- `list()` filters by state, source and name, and sorts by `detectedAt` or by `[source desc, score desc]`, because Postgres puts NULL scores first on DESC.
- `Team.priority` is `Int @default(99)` (1–5 in use, plus 99). `Team.accessLevel` is a nullable string. `Team.isFund` is a boolean. `teams/team-public-visibility.ts` already handles "null is visible" for L0.
- The `scorecard-coverage-and-real-web-search` change is on prod, but its deltas were never synced into `openspec/specs/`.

## Goals / Non-Goals

**Goals:**
- Each rule decision is a pure function of plain inputs, so unit tests cover it without Prisma.
- The new rule drains the existing queue without new AI calls.
- Every automatic closure can be explained from the candidate row alone.

**Non-Goals:**
- Options A–D from the ticket, the schedule (LAB-3614) and the AI prompt.
- Hiding existing L0 scorecard rows from the scorecards list. They stay as they are and stop being refreshed.
- A schema change or a data migration.

## Decisions

### D1. "Checked team" filter in one place

A new exported `SCORECARD_CHECKED_TEAM_WHERE: Prisma.TeamWhereInput = { OR: [{ accessLevel: null }, { accessLevel: { notIn: ['L0', 'Rejected'] } }] }` sits in the scorecard module, and the list of excluded levels comes from `PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL` plus `'Rejected'`. `claim()` adds it to its `where`. Both `routeActivityScore()` and the run's dismissal step use the matching predicate `isScorecardExcludedAccessLevel(level)`.
*Alternative:* a plain `accessLevel: { notIn: [...] }`. It was rejected because SQL drops NULL rows, which would silently stop checking teams with no level.

### D2. Priority as the first sort key for claiming and AI calls

`claim()` selects `priority` and sorts by `[priority asc, never-checked first, oldest checkedAt]` before the slice. The AI sort becomes `priority asc → aiTier → oldest aiScoredAt → uid`. The claimed team select gains `priority`; routing reads `isFund` itself.
*Alternative:* tier first, then priority. The ticket wants important teams checked first. Prod has 402 priority 1–3 teams out of 1,149 checked teams, which is below the cap of 500, so lower-priority never-scored teams still get at least about 100 calls per run. The LAB-3642 fix (never-scored before rescores) still holds within each priority.

### D3. The dead-website rule as a pure module

`team-closure-review/dead-site-rule.ts` exports:

```ts
type DeadSiteInput = {
  score: number; consecutiveWebsiteFailures: number; websiteOutcome: string | null;
  priority: number; isFund: boolean; adminKeptAlive: boolean; aliveWithinWindow: boolean;
};
evaluateDeadSiteRule(input, settings): { close: true; signals: DeadSiteSignals } | { close: false; reason: string }
```

The constants are fixed in code: failures ≥ 2, eligible priorities {4, 5, 99}, window 365 days. Only the flag and the minimum score are settings (D5). `adminKeptAlive` is true when any `ACTIVITY_SCORECARD` candidate of the team is `REACTIVATED`, or is `DISMISSED` with a reviewer other than `system`. `routeActivityScore()` already loads all of the team's candidates, so this needs no extra query.
The priority guard for the 95% rule (`priority <= 3 → no auto`) goes into the same module as `isProtectedPriority(priority)`, so both rules share one definition.
*Alternative:* count PARKED and SHUTDOWN_COPY as "dead" too. A prod check on 2026-12-22 found 0 extra teams at score ≥ 80, and a broader definition would change suspicion behaviour. FOREIGN_REDIRECT is excluded because it is often a rebrand or an acquisition that still operates.

### D4. 365-day alive lookup

`findAliveSignals(db, uids, now, windowDays?)` takes an optional override. When it is given, every kind uses that window. The default behaviour is unchanged. The rule calls it with `365` for one team at routing time, and for the batch of candidate teams in the run (5 grouped queries in total, not 5 per team).
It is called **before** the routing transaction opens, because the network-free queries still take time and the review lock should stay short. A failure is caught: the rule gets `aliveWithinWindow = undefined → no close`, and the error is logged.

### D5. Settings

In `team-closure-config.ts`:
- `isDeadSiteAutoConfirmEnabled(env)`: reads `TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED`, true only for `"true"`. It is independent of `TEAM_CLOSURE_AUTO_CONFIRM_ENABLED`, so prod can keep the 95% rule on and the new rule off.
- `deadSiteMinScore(env)`: reads `TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE`, an integer from 1 to 100, default 80. A value below the review threshold falls back to 80, because the rule can only see teams that have a candidate.

Both get lines in `.env.example` next to the other `TEAM_CLOSURE_*` and `TEAM_ACTIVITY_*` lines. The team builds this ticket by hand, so the AutoDev deny-list question in the ticket does not apply.

### D6. Routing order inside `routeActivityScore()`

The order of checks:
1. The score is null → noop.
2. The team is not ACTIVE, or its access level is L0/Rejected → noop.
3. An open Affinity candidate exists → noop.
4. A score below review → dismiss the open candidate.
5. Compute `auto95` (existing rule, plus `!isProtectedPriority`) and `deadSite` (D3, only if the flag is on).
6. The existing cooldown check runs before a new candidate is created, as today. A `deadSite` close is never suppressed by the cooldown, because `adminKeptAlive` already rules out every team the cooldown protects.
7. Close if `auto95 || deadSite.close`. Otherwise open or refresh.

The candidate `signals` JSON stays `{ type: 'activity', strongUrls, websiteOutcome }` and gains `rule: 'strong_evidence' | 'dead_site'` on automatic closures. A `dead_site` closure also gets `{ score, consecutiveWebsiteFailures, priority, aliveWindowDays: 365 }`. `evidenceHash` is unchanged, so cooldown and refresh behaviour stay the same.
The existing log line becomes `Team auto-closed from activity score: team=<uid> rule=<rule> score=<n> failures=<n> website=<outcome> priority=<n>`.

### D7. New steps in the closure review run

`runReview()` keeps its Affinity transaction as it is. After it, `applyScorecardRules()` runs:
1. One `updateMany`: OPEN, `ACTIVITY_SCORECARD`, team accessLevel in (L0, Rejected) → DISMISSED, `system`, note `NOT_CHECKED_ACCESS_LEVEL_NOTE = 'Team access level is not checked (L0 or Rejected)'`. This is idempotent.
2. If the dead-site flag is on: load the OPEN scorecard candidates of ACTIVE teams with the team's priority, `isFund`, scorecard `consecutiveWebsiteFailures`, the stored website outcome and the candidate history. Run one batched 365-day alive lookup. For each match, in its own short transaction under the review lock, re-read the candidate (it must still be OPEN, and the team still ACTIVE), confirm it with the D6 signals, and set the team INACTIVE.
The result gains `notCheckedDismissed` and `deadSiteClosed` counts. The cache is reset if anything closed.
*Alternative:* do it inside the Affinity transaction. Rejected, because about 200 candidates with alive lookups would stretch a lock that every routing call waits on.
*Alternative:* a SQL `UPDATE` migration for the 46 L0 rows. Rejected, because the run is idempotent, keeps working when teams later become L0, and needs no migration review.

### D8. List API

The DTO gets `sort: 'detectedAt' | 'score' | 'priority'` and an optional `priority`. Zod is 3.19, which has no `z.coerce`, so `priority` follows the DTO's `z.preprocess` pattern: empty or missing → undefined, otherwise `Number(value)` checked as an integer from 1 to 99. A non-integer gives a 422 through the existing ZodValidationPipe, like the other list parameters.
The priority sort is `[{ team: { priority: 'asc' } }, { source: 'desc' }, { score: 'desc' }, { detectedAt: 'desc' }, { uid: 'asc' }]`. Prisma 4.4 has no `nulls: 'last'`. The existing source-desc trick puts scorecard rows (which have a score) before Affinity rows within each priority, so NULL scores still come last.
The filter becomes `team: { priority }`, merged with the existing `team.name` filter into one `team` object.
`CANDIDATE_SELECT.team` gains `priority`, and the response adds `team.priority`. This is additive.

### D9. Back-office

`useTeamClosureCandidates` filters gain `priority: number | null`, and `sort` gains `'priority'`. The page gets:
- a "Priority" option in the sort select;
- a priority select (All, 1, 2, 3, 4, 5, 99) that resets the page to 1 and is part of the `ListPagination` key;
- `P<n>` next to the team name.

The auto badge reads `Auto · dead website` or `Auto · strong evidence` from `signals.rule`, with a fallback to `Auto` for older rows. A `dead_site` row lists its failures, website outcome, priority and window in the Signals cell. `ActivitySignals` gains these optional fields.

## Risks / Trade-offs

- [The rule closes a team that is alive but has no website and no LabOS activity] → Four conditions must agree, the rule never touches P1–3 teams, funds or teams an admin kept, every closure shows its signals, and reactivation is one click and permanent. The flag stays off until a dev check and the user's go-ahead.
- [P1–3 rescores take AI slots from never-scored lower-priority teams] → There are 402 P1–3 teams against a cap of 500, and only eligible teams count. The run stats (`overCap`) show it if this changes.
- [A run's alive lookup uses the scorecard's last website data, which can be up to one scorecard cycle old] → The failure streak only grows on real failed checks. A team that recovers resets the streak on its next check, and the rule then stops matching.
- [The L0 dismissal only happens when the closure review runs] → The migration plan includes one manual run after deploy.
- [Specs drift because the coverage change has not been synced] → Task 1.1 syncs it first.

## Migration Plan

1. Merge into `develop` (one PR). The dev API redeploys.
2. On dev: run `POST /v1/admin/team-closure-candidates/run` and check that the open scorecard candidates of L0 teams are dismissed. Turn the flag on for dev only (SSM `/dev/directory-service/TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED=true`, then redeploy), run again, and check the closures and their signals in back-office.
3. Prod release through `develop → main`. Run the closure review once (or wait for the weekly job) to clear the L0 candidates. With the flag still off, the queue should be about 196.
4. Turning the flag on for prod is a separate step, after the user confirms. Expected: about 36 closures on the first run, leaving about 160 open.

Rollback: turn the flag off (SSM and redeploy) to stop new closures. Reactivate closures one by one in back-office. Reverting the code restores the old ordering and checking. Dismissed L0 candidates stay dismissed, and that is intended.
