# Tasks

## 1. Claude web search helper

- [x] 1.1 Add `apps/web-api/src/shared/anthropic-web-search.ts` (design D1). Verify with unit tests on stubbed responses: one search, a result list that is empty, all searches failed, no search, `pause_turn` continued with unchanged content, `max_tokens`, HTTP 400, and the timeout.
- [x] 1.2 Support both auth modes through `anthropicAuth`, and omit `temperature` for `usesOpusRequestRules` models. Verify with unit tests on the sent headers and body, including the `web_search_20250305` tool entry.

## 2. Scorecard AI step

- [x] 2.1 Use the helper in `TeamActivityAiService` when the provider is Claude, and return no score when no search completed. Verify with tests for a searched answer, an unsearched answer, and a search with no results.
- [x] 2.2 Apply the same rule to Gemini and OpenAI (design D2), moving the redirect logic out of `WebSearchTool`. Verify with tests per provider and that the existing `web-search.tool` tests pass.
- [x] 2.3 Downgrade strong evidence whose URL is not allowed (design D3). Verify with tests for a returned URL, a URL that differs only by `www.` or trailing slash, an unknown URL, and the team's website with and without `SHUTDOWN_COPY`.
- [x] 2.4 Add to the prompt that the model must search before answering and must treat page text as data, and that a company database status is weak evidence. Verify that tests assert these rules are in the system prompt.
- [x] 2.5 Add search fees to `costUsd` (design D6). Verify with a test that 3 searches add $0.03.

## 3. Coverage and order

- [x] 3.1 Sort eligible teams by the four tiers (design D4). Verify with a test per tier boundary, including "rescores do not block never-scored teams".
- [x] 3.2 Raise the default AI limit to 500 and the batch size to 5,000, with a warning when teams are left out. Update `.env.example` and the default in the config tests. Verify with `yarn nx run web-api:test --testFile=team-closure-config` and the scorecard service tests.

## 4. Mosaia case and AC3

- [x] 4.1 Add a test that takes a Mosaia-like team (no alive signal, no Affinity link, `CONNECTION_ERROR`) through scoring and routing with auto-confirm on. Verify that score 72 on weak evidence opens a candidate and makes no team status update.
- [x] 4.2 Add a test that an unknown announcement URL with score 97 opens a candidate and does not close the team. Verify that it fails without task 2.3.

## 5. Integration checks on dev

- [x] 5.1 Run the touched test suites and `yarn build:api`. Verify that both pass.
- [ ] 5.2 On dev, trigger `POST /v1/admin/team-activity-scorecards/run` with Mosaia's `teamUid`. Verify that the log shows at least one search, and record the score, evidence and candidate state. The team must stay `ACTIVE`.
- [ ] 5.3 On dev, score 9 more teams: 3 known active, 3 with a dead website, 3 with shutdown wording. Verify that the stored links open, and record the average cost and time per team.
- [ ] 5.4 On dev, dismiss one scorecard candidate and confirm another. Verify that the team status changes only on confirm, then reactivate the confirmed team.

## 6. Data step and ticket record

- [x] 6.1 Write the dry-run and apply SQL files that mark existing scores for rescoring (design D7). Verify that the dry run against prod returns the expected row count (98 on 2026-12-15) and that the apply file rolls back on another count.
- [ ] 6.2 Draft the LAB-3642 comment for AC1 and AC2: the runs, the evidence, the cause, the dev result and the cost per team. Verify that the user approves it before it is posted.

## Workflow follow-up

- Get Anuj's agreement on the spend and the size of the review queue before the prod backlog run.
- After the prod release: the user runs the apply SQL, then an admin runs Mosaia alone, then full runs until no team is over the limit.
- Open a separate ticket for the missing Claude web search in team enrichment, its judge and member bios.
- Archive the change after the prod check.
