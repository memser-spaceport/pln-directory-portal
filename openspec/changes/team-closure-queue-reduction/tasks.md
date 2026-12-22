# Tasks

## 1. Setup

- [x] 1.1 Create the branch `feat/LAB-3741-narrow-inactive-team-check` from an up-to-date `develop` (single PR into `develop`) and verify `git branch --show-current` shows it
- [x] 1.2 Sync the `scorecard-coverage-and-real-web-search` delta specs into `openspec/specs/team-activity-scorecard/spec.md` (`/opsx:sync`, change not archived) and verify `openspec validate team-closure-queue-reduction` passes, with each MODIFIED header matching a main-spec requirement

## 2. Scorecard: checked teams and priority order

- [x] 2.1 Add `SCORECARD_EXCLUDED_ACCESS_LEVELS` (`L0` from `PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL`, plus `Rejected`), `isScorecardExcludedAccessLevel()` and the null-safe `SCORECARD_CHECKED_TEAM_WHERE` (design D1), then add the filter to `claim()`. Verify with new cases in `team-activity-scorecard.service.spec.ts`: a full run over only L0/Rejected teams claims 0 and makes no probe or AI call, and a team with a null access level is claimed
- [x] 2.2 Sort the claim by `priority`, then never checked, then oldest `checkedAt`; select `priority` on claimed teams (routing reads `isFund` itself). Verify with a spec case where the run limit is lower than the number of teams and the lower-priority-number team is taken
- [x] 2.3 Make the AI-call sort `priority → aiTier → oldest aiScoredAt → uid` (design D2). Verify with spec cases: with cap 1, a priority 1 team is scored before a priority 5 team of the same tier; and the existing "rescores do not block never-scored teams" case still passes within one priority
- [x] 2.4 Add the optional `windowDays` override to `findAliveSignals` (design D4). Verify in `alive-signals.spec.ts` that with `365`, a 300-day-old news item and a 300-day-old job count, and that the default windows are unchanged

## 3. Dead-website rule and settings

- [x] 3.1 Add `isDeadSiteAutoConfirmEnabled()` and `deadSiteMinScore()` to `team-closure-config.ts` (design D5) and their lines to `.env.example`. Verify in `team-closure-config.spec.ts`: off unless `"true"`, default 80, out-of-range or below-review values fall back to 80
- [x] 3.2 Create `team-closure-review/dead-site-rule.ts` with `evaluateDeadSiteRule()`, `isProtectedPriority()`, the `DEAD_SITE_RULE`/`STRONG_EVIDENCE_RULE` names and the signals shape (design D3). Verify with `dead-site-rule.spec.ts` covering: a match; score 79; 1 failure; a PARKED outcome with 0 failures; priority 1, 2 and 3; a fund; admin kept alive; an alive signal in the window; an unknown alive result

## 4. Routing a score

- [x] 4.1 In `routeActivityScore()`, return noop for an L0/Rejected team, add the priority 1–3 guard to the 95% rule, and tag its closures with `rule: 'strong_evidence'`. Verify in `team-closure-review.service.spec.ts`: a priority 1 team scored 98 with a strong URL gets an OPEN candidate, a priority 5 team still auto-closes, and an L0 team gets no candidate
- [x] 4.2 Apply the dead-website rule in routing (design D6): load the team's priority, `isFund` and scorecard `consecutiveWebsiteFailures` in the transaction, run the 365-day alive lookup before it, and derive `adminKeptAlive` from the loaded candidates. Store the D6 signals and write the new log line. Verify with spec cases for the scenarios in `specs/team-closure-review/spec.md`: rule on/off, P2, fund, reactivated before, lookup failure (logged, no close), and the closure signals on the CONFIRMED row
- [x] 4.3 Verify that the scorecard and closure review suites pass: `yarn nx run web-api:test --testFile=team-activity-scorecard` and `--testFile=team-closure-review` (including `team-activity-review-flow.spec.ts`)

## 5. Closure review run

- [x] 5.1 Add `applyScorecardRules()` after the Affinity transaction in `runReview()`: dismiss OPEN scorecard candidates of L0/Rejected teams with `NOT_CHECKED_ACCESS_LEVEL_NOTE` and reviewer `system`. Verify with spec cases: L0 and Rejected scorecard candidates are dismissed, an L0 Affinity candidate is untouched, a second run changes nothing, and the result counts `notCheckedDismissed`
- [x] 5.2 When the flag is on, check OPEN scorecard candidates against the rule using stored scorecard data and one batched 365-day alive lookup, and close each match in its own locked transaction after re-checking OPEN/ACTIVE (design D7). Verify with spec cases: a matching P99 candidate closes with no AI call, a P3 one stays open, nothing changes with the flag off, `deadSiteClosed` is counted and the teams cache is reset only when something closed

## 6. List API

- [x] 6.1 Add `sort=priority` and the `priority` filter to `ListClosureCandidatesQuerySchema` (preprocess pattern, integer 1–99), implement the ordering and filter in `list()`, and add `team.priority` to `CANDIDATE_SELECT` and the response (design D8). Verify with service spec cases for the "An admin sorts by priority" order and "priority 3 → 0 items", and with a controller spec case where `priority=0` or `priority=high` returns 422
- [x] 6.2 Verify that the API builds with `yarn build:api`

## 7. Back-office

- [x] 7.1 Extend `useTeamClosureCandidates` types and filters (`priority`, `sort: 'priority'`, optional `rule`/dead-site fields on `ActivitySignals`) and send `priority` only when set. Verify that the hook's query params come out right in `ClosureReviewPage.spec.tsx`
- [x] 7.2 On `pages/teams/closure-review.tsx`, add the Priority sort option, the priority select (All, 1–5, 99; resets to page 1; part of the pagination key), `P<n>` next to the team name, the `Auto · dead website` / `Auto · strong evidence` badge with the `Auto` fallback, and the dead-website signals in the Signals cell. Verify with new `ClosureReviewPage.spec.tsx` cases for the filter, the sort, the priority label and the dead-website badge, then run `yarn nx run back-office:test --testFile=ClosureReviewPage`

## 8. Integration check

- [x] 8.1 Run the local flow: local API with the dead-site flag on, plus back-office, against seeded teams (one L0 with an OPEN scorecard candidate, one P5 candidate with score 85, 3 failures and no alive signal, one P2 one with the same data). Run `POST /v1/admin/team-closure-candidates/run` and verify in back-office that the L0 candidate is system-dismissed, the P5 team is auto-closed with dead-website signals and can be reactivated, the P2 one is still open, and the priority sort and filter work
- [x] 8.2 Run `openspec validate team-closure-queue-reduction --strict` and verify that it passes

## Workflow follow-up

- Open one PR `feat/LAB-3741-narrow-inactive-team-check` → `develop`, link it on LAB-3741, move the ticket to Code review. Don't wait for CI.
- After merge, check dev: closure review run dismisses L0 candidates. Turn the dead-site flag on for dev (SSM plus redeploy, ask first) and check the closures in back-office.
- Prod: release through `develop → main`, run the closure review once, and confirm that the L0 candidates are gone (about 196 open). Turning `TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED` on for prod needs the user's go-ahead (expect about 36 closures, about 160 open).
- File separate tickets for options A–D if the user wants them.
- Archive this change after prod. The `scorecard-coverage-and-real-web-search` change is archived first or alongside it.
