# Proposal

## Why

The inactive-team check (LAB-3741, Goal LAB-3393) scores every active team, including L0 teams that are hidden from the public, and it leaves 242 candidates on the closure review page. Admins cannot work through that queue, and important teams are mixed in with placeholders. The check should skip teams that do not matter, put important teams first, and close clear low-priority cases on its own. A team must still have two agreeing pieces of evidence before it closes.

Prod numbers (2026-12-22, read-only): 46 of the 242 open candidates are L0 teams. Of the L1 candidates, 37 score 80 or more, failed two or more website checks in a row, have priority 4, 5 or 99 and are not funds. 36 of those 37 have no alive signal in 12 months. With the changes below, the queue drops to about 160 without one new AI call.

## What Changes

- The scorecard run no longer checks teams with the access level `L0` or `Rejected`. A team with no access level is still checked.
- The closure review run dismisses open scorecard candidates of `L0` and `Rejected` teams. The reviewer is `system` and the note gives the reason. Affinity candidates are not changed.
- The scorecard run claims teams and makes AI calls in team priority order (1 first, 99 last). The current order (tier, oldest AI score) breaks ties.
- The closure candidate list gets `sort=priority` (priority, then score, then newest) and a `priority` filter. Each item's team gains a `priority` field. Nothing else in the response changes.
- The back-office closure review page gets a "Priority" sort option, a priority filter and the priority next to each team name. An automatic closure shows which rule closed the team.
- New rule, **dead-website auto-close**, behind its own flag `TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED`, off by default. A team closes without an admin only when all of these hold:
  - the score is at or above `TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE` (default 80);
  - the website check failed on 2 or more checks in a row (unreachable: DNS, connection, 404/410, 5xx);
  - there is no alive signal of any kind in the last 365 days;
  - the team's priority is 4, 5 or 99;
  - the team is not a fund;
  - no admin has ever dismissed or reactivated a scorecard candidate for the team.

  The rule runs when a score is routed and in each closure review run over open scorecard candidates, so the existing queue drains without AI calls. Each closure stores its signals on the confirmed candidate and writes one log line.
- Priority 1–3 teams never close through a scorecard rule. This covers the new rule and the existing "score above 95 with strong evidence" rule; those teams get an open candidate instead. Affinity deal-status closure keeps its current rule.

Decisions taken for this change (the ticket asked Anuj; the user asked for them to be settled for the business goal):
- Only the recommended two-signal rule is built. Options A (email the team), B (founders moved on), C (company data source) and D (bulk actions) are left for separate tickets.
- Funds always go to review under the new rule.
- Parked pages, shutdown pages and foreign redirects do not count as a dead website for the new rule. On prod, parked and shutdown pages would add no teams, and a redirect is often a rebrand.
- A team an admin has ever kept alive goes to review, never to the new rule.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `team-activity-scorecard`: `L0` and `Rejected` teams are not checked; teams are claimed and AI-scored in priority order; the "weak evidence goes to review" rule names the dead-website exception.
- `team-closure-review`: list sort by priority and priority filter; back-office priority controls and rule label; priority 1–3 guard on the 95% rule; system dismissal of `L0`/`Rejected` scorecard candidates; the new dead-website auto-close rule.

Note: the merged change `scorecard-coverage-and-real-web-search` (on prod since 2026-12-16) has not synced its specs yet. This change's `team-activity-scorecard` deltas build on its text, so its specs are synced first (task 1.1).

## Impact

- `apps/web-api/src/team-activity-scorecard/`: `team-activity-scorecard.service.ts` (claim filter, claim and AI order), `alive-signals.ts` (a window override for the 365-day lookback).
- `apps/web-api/src/team-closure-review/`: `team-closure-review.service.ts` (list, routing, run), `team-closure-config.ts` (two new settings), `dto/team-closure-review.dto.ts` (`sort=priority`, `priority`), and a new pure rule module.
- `apps/back-office`: `pages/teams/closure-review.tsx`, `hooks/teams/useTeamClosureCandidates.ts`, `specs/team-closure/ClosureReviewPage.spec.tsx`.
- `.env.example`: two new lines. No schema change and no migration: the candidate `signals` JSON gains fields.
- API: additive only (new query values, `team.priority` in list items). Existing callers are unaffected.
- Ops: after deploy, one closure review run (scheduled or `POST /v1/admin/team-closure-candidates/run`) dismisses the L0 candidates. The new rule stays off until the flag is set per environment through SSM in pl-infra-pipeline.
