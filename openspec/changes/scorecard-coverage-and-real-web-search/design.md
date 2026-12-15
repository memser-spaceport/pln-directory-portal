# Design

## Context

See proposal.md for the findings. The facts that shape the approach:

- `TeamActivityAiService.score` calls `generateText` with `AiProviderService.getWebSearchTool`. For Claude that returns a provider-defined tool which `@ai-sdk/anthropic` 1.2.12 does not send. The comment on `getWebSearchTool` already says so. The SDK's response schema also has no search block types, so the SDK could not parse a searched answer.
- AI Search (`husky/tools/web-search.tool.ts`) has the same limit and searches with Gemini instead.
- `LogoVerificationService.verifyWithAnthropic` already calls the Claude Messages API with `fetch` and the shared `anthropicAuth` (API key or WIF).
- In prod, 260 teams without an alive signal have a suspicious website; 164 of them were never AI-scored. The current order is suspicious first, then oldest score. Every score is due again after 30 days, so on a monthly schedule those 260 teams would use all 50 calls in every run and the other teams would never be scored.
- The 50 AI calls of 15 Dec averaged 5 seconds each. The claim lease is 2 hours.

## Goals / Non-Goals

**Goals:**
- Every score rests on a search that ran, and every strong link can be traced to a page.
- The backlog clears in a few runs and no group of teams can block another.

**Non-Goals:**
- Upgrading the AI SDK, or fixing search in team enrichment and member bios.
- Tuning the prompt or thresholds so that Mosaia gets a given score.
- A new website outcome for certificate errors or unpublished Softr pages. `CONNECTION_ERROR` already makes the team suspicious after two failures.

## Decisions

### D1. Call Claude web search directly through a shared helper

Add `apps/web-api/src/shared/anthropic-web-search.ts` with one function. Input: model, system, prompt, max searches, timeout. Output: text, the URLs the search returned, the number of completed searches, and usage.

- It posts to `/v1/messages` with the tool `{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }` and authenticates through `anthropicAuth`, as logo verification does.
- `text` joins the text blocks after the last search result. Citations split the answer into many text blocks, and text before a search is only commentary.
- A search is completed when its `web_search_tool_result` has a list as `content`, even an empty one. An error is a single object.
- On `stop_reason: "pause_turn"` it sends the assistant content back unchanged, at most 3 times. On any other unfinished stop (`max_tokens`, `refusal`) or a non-2xx status it throws.
- It omits `temperature` for models that match `usesOpusRequestRules`.
- A timeout of 120 seconds per team stops one slow call from holding a slot.

*Alternatives:*
- **Gemini grounding, as AI Search does.** Less code, but the scorecard was moved off Gemini because its dev quota ran out, and grounding links are temporary redirects that need resolving before they can be checked.
- **Upgrade the SDK.** It would fix every caller, but `ai` 4.0.19 is used across the API and by the Opus fetch adapter. Too wide for this ticket.
- **Rewrite the SDK's request and response in a fetch wrapper.** Needs the search blocks stripped from the response, which loses the URLs that D3 needs.

### D2. Gemini and OpenAI stay supported, with the same rule

`TeamActivityAiService` uses the helper when the resolved provider is Claude, and the current `generateText` path otherwise. On that path:
- Gemini: a search completed when the grounding metadata has search queries or chunks. Chunk links are resolved with the redirect logic from `WebSearchTool`, moved to a shared function.
- OpenAI: the installed `ai` version does not expose the sources, so a search cannot be proven. The service logs an error and returns no score.

The provider is resolved through a small public method on `AiProviderService`, which keeps the env rules in one place.

### D3. Strong evidence needs a known URL

`normalizeEvidenceItem` gets the set of allowed URLs: those the search returned, plus the website's original and final URL when the probe outcome is `SHUTDOWN_COPY`. URLs are compared without scheme, `www.`, tracking parameters, fragment and trailing slash, and with the host in lower case. Other query parameters count, because some sites address a page with them (`/?p=12`). No match downgrades the item to `WEAK`; its URL is kept so an admin can still open it.

The prompt also says that a status in a company database (PitchBook, Crunchbase) or an article by someone else is a weak `NEWS_REPORT`. In the first live call the model labelled Mosaia's PitchBook status an official announcement, and the URL check alone cannot catch that.

The check sits where strength is already re-checked, so `routeActivityScore` and the auto-confirm rule do not change.

### D4. Order of AI calls

Eligible teams are sorted by tier, then by oldest `aiScoredAt`, then by team uid so the order is stable:

1. Suspicious, and never scored or with a new suspicion class.
2. Never scored, not suspicious.
3. Rescore, suspicious.
4. Rescore, not suspicious.

### D5. Limits

- `DEFAULT_AI_MAX_PER_RUN` goes from 50 to 500, which is also the existing maximum. The backlog then clears in 4 runs. An admin can trigger runs from the API, so it need not take 4 months. At 20 seconds a call and concurrency 3, 500 calls take about 55 minutes, inside the 2-hour lease.
- `MAX_TEAMS_PER_RUN` goes from 2,000 to 5,000. The run logs a warning when it still leaves teams out.

*Alternative:* no limit. Rejected: the limit is the only guard on spend.

### D6. Cost in the usage entry

`buildUsageEntry` prices tokens only. The helper's caller adds $0.01 per search to `costUsd`, so the run log and `aiUsage` show the real cost.

### D7. Rescore the existing scores with SQL

The 98 scores are less than 30 days old, so the job would keep them until then. One SQL file sets `aiScoredAt` to null on those rows, after the fix is in prod. The files are `sql/rescore-dry-run.sql` and `sql/rescore-apply.sql`. The scores stay visible until replaced. Routing then refreshes each open candidate, or closes it when the new score is below 50. A person runs the file. It is one transaction with a row-count guard, after a read-only dry run.

## Risks / Trade-offs

- [Higher spend] → Measure cost per team on dev with 10 teams first. The limit can be lowered by env without a release.
- [A wave of review candidates] → The share of scores at 50 or above may put hundreds of teams in the queue. Run the backlog in steps and check the queue with Anuj after the first 500.
- [Search is disabled for the organization] → The API answers 400, the call fails, no score is stored, and the log names the reason. The dev check finds this before prod.
- [Rate limits at concurrency 3] → Failed teams keep their place and are retried on the next run.
- [Mosaia scores below 50] → Then the rules do not require review. Report the score and evidence to Anuj instead of tuning the prompt for one team.
- [Web page text tries to steer the model] → The prompt says that page text is data. Strong evidence still needs a returned URL, and auto-confirm stays a separate flag.

## Migration Plan

1. Branch `fix/LAB-3642-scorecard-coverage` from `lab-3393`, after merging `develop` into `lab-3393`. Task PR → `lab-3393` → `develop`.
2. On dev: score Mosaia and 9 other teams one by one. Check searches, links and cost.
3. Release to prod with auto-confirm off.
4. A person runs the rescore SQL, then an admin triggers a run for Mosaia only, then a full run.
5. Rollback: revert the release. No schema changes. Scores and candidates written meanwhile stay valid.

## Open Questions

- Whether prod keeps 500 calls per run after the backlog is clear. This is an env value (`TEAM_ACTIVITY_AI_MAX_PER_RUN`), to be set with Anuj from the measured cost.
