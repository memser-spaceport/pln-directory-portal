# Proposal

## Why

The closure review from LAB-3393 / LAB-3397 is in prod. It only flags teams linked to an Affinity company, and an admin has to confirm every flag, even when Affinity already says "Portfolio - Inactive". LAB-3567 changes the rules. An Affinity inactive mark closes the team without approval. Every other team gets an AI scorecard with the chance it is inactive. A score above 95% closes the team without approval, and a lower score goes to an admin. Most LabOS teams have no Affinity link, so without a second source most closed teams are never found. Scoring every team with a web-search AI call every week would cost too much, so the checks must run cheapest first.

## What Changes

- **Affinity auto-close (LAB-3567 R1).** When a linked Affinity company's deal status matches a closure keyword, the review sets the team `INACTIVE` without approval and records an auto-confirmed candidate. A match only in tags still goes to admin review. Auto actions are off unless `TEAM_CLOSURE_AUTO_CONFIRM_ENABLED=true`. With the flag off, these matches go to the admin queue as they do today.
- **Team activity scorecard (R2), new.** Each active team gets one scorecard row with a 0–100 "chance inactive" score, the signals behind it and the time it was checked. The checks run cheapest first, and each step stops when it has an answer:
  1. **Free DB signals.** Recent team news, a job opening seen live recently, a member profile edit, a recent event guest record, or recent Affinity contact. Any of these marks the team alive with a low score, and no network or AI call is made.
  2. **Free website check.** The team's website is fetched with the browser headers the enrichment already uses. The check records DNS failure, connection error, HTTP 404/410/5xx, a parked or for-sale domain, a redirect to another company's domain, and shutdown or acquisition wording on the page. A site counts as unreachable only after two failed runs in a row.
  3. **AI with web search.** Only for teams with a suspicious website result, or with no alive signal and no AI score in the last 30 days. Each run has a cap and a concurrency limit. The AI returns a score, a short summary and evidence items, each with a kind, a strength (strong or weak), a source URL and a date. When the website looked suspicious and the team has a LinkedIn handler, the ScrapingDog company profile is passed in as context.
- **Score routing (R3, R4).** A score above 95 (strictly above, configurable) **and** at least one strong evidence item with a source URL closes the team without approval. Strong evidence means an official closure, shutdown or sunset announcement, or an acquisition after which the product no longer runs on its own. A score from 50 up to 95, or a high score with only weak evidence, opens an admin review candidate. Weak evidence includes an unreachable site, a parked domain, a dormant LinkedIn or X profile, or a LinkedIn page that says inactive. The team keeps its status until an admin decides. A score below 50 creates no candidate. When no score is available, the team is skipped and retried on the next run.
- **Closure candidates get a source and a decision path.** `TeamClosureCandidate` gains `source` (`AFFINITY` | `ACTIVITY_SCORECARD`), `score`, and `autoConfirmed`. Admins can filter by source. Auto-confirmed rows appear on the Confirmed tab with an "Auto" badge.
- **Fixes to the shipped review:**
  - An open candidate whose evidence is gone (the Affinity status changed, or a new score fell below the review floor) is closed by the system as dismissed with a note. Today it stays open until an admin dismisses it.
  - New admin **Reactivate** action on a confirmed candidate. It sets the team back to `ACTIVE` and records the reversal. This is the undo for auto-closes. A reactivated team is not closed again on the same evidence. A scorecard candidate that an admin dismissed or reactivated stays closed for 90 days unless new strong evidence appears.
- **Metrics.** A new admin endpoint returns counts by source and decision path (auto-confirmed, admin-confirmed, dismissed, open, reactivated) with no team or member details. The ticket's QA metric reads from it.
- **Back-office.** The closure review page gets a source filter, score and AI evidence on each row, the Auto badge, and the Reactivate action. A new Scorecards tab lists every team's score, its signals and when it was checked. This satisfies AC2: every scored team shows its percentage.

## Capabilities

### New Capabilities
- `team-activity-scorecard`: The per-team "chance inactive" score: tiered free and paid checks, the AI scorecard, rescoring cadence and cost limits, and the admin scorecard list.

### Modified Capabilities
- `team-closure-review`: An Affinity deal-status match closes the team without approval (behind a flag). Candidates now also come from the activity scorecard, with score routing. The system closes stale open candidates. Admins can reactivate a confirmed team. Candidates carry a source, a score and an auto flag, and outcome counts are exposed. This capability is still in the unarchived `team-closure-review` change, which is in prod. That change has to be synced or archived first, so this delta has a base.

## Impact

- **Database**: new `TeamActivityScorecard` table, one row per team. New `TeamClosureCandidateSource` enum. `TeamClosureCandidate` gains `source`, `score`, `autoConfirmed`, `reactivatedAt` and `reactivatedByEmail`. `TeamClosureCandidateState` gains `REACTIVATED`. The migration backfills existing rows with `source = AFFINITY`. The table name avoids the existing `TeamActivity` model.
- **web-api**: `team-closure-review` module. The service gains auto-confirm, stale-close, reactivate and stats. A new activity scorer has the DB signals, a website probe, an AI scorer on `AiProviderService` (`TEAM_ACTIVITY_AI_PROVIDER`), and an optional ScrapingDog context call. A second cron runs the scorecard. It reuses `BROWSER_REQUEST_HEADERS`, `p-limit` and the team-enrichment usage and cost logging.
- **back-office**: `pages/teams/closure-review.tsx` (filters, badge, reactivate), plus a scorecards tab and its hook.
- **Env** (pl-infra-pipeline per-env config): `TEAM_CLOSURE_AUTO_CONFIRM_ENABLED` (default off), `TEAM_ACTIVITY_SCORECARD_JOB_ENABLED` (default off), `TEAM_ACTIVITY_SCORECARD_CRON`, `TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD` (95), `TEAM_ACTIVITY_REVIEW_THRESHOLD` (50), `TEAM_ACTIVITY_AI_MAX_PER_RUN` (50), `TEAM_ACTIVITY_RESCORE_DAYS` (30), `TEAM_ACTIVITY_DISMISS_COOLDOWN_DAYS` (90), `TEAM_ACTIVITY_AI_PROVIDER`.
- **Cost**: the DB and website steps are free. AI calls are capped per run and per team per 30 days. ScrapingDog runs only for suspicious teams that have a LinkedIn handler.
- **Out of scope**: inactive affiliations on member profiles (LAB-3568), team or member notifications, and v2 UI changes. The v2 team page already handles `INACTIVE`.
- **Production**: LAB-3567 does not authorize a production status change. Both auto flags stay off in prod until the PO turns them on. In the first prod pass, scores are recorded and candidates are queued, but no team is changed.
- **Unknowns (ticket TBD)**: the rule at exactly 95% (this plan uses strictly above), the action when no score is available (this plan skips and retries), the review interval (weekly), and the review floor of 50, which the ticket does not set. All four are config values.
