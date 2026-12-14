# Design

## Context

- The shipped closure review (`apps/web-api/src/team-closure-review/`, change `team-closure-review`, in prod) works like this. `TeamClosureReviewService.runReview()` reads linked `AffinityCompany` rows in one transaction under `pg_advisory_xact_lock(hashtext('team-closure-review'))`. It matches keywords with `team-closure-signals.ts` and creates, refreshes or skips `TeamClosureCandidate` rows by `evidenceHash`. `confirm` / `dismiss` are admin-only under `v1/admin/team-closure-candidates`. Confirm sets `Team.status = INACTIVE` (access level kept) and resets the `teams` cache. A partial unique index allows one `OPEN` candidate per team. The weekly job is gated by `TEAM_CLOSURE_REVIEW_JOB_ENABLED`.
- Known gaps from QA and the memory notes: an open candidate whose evidence disappears stays open, and the UI has no undo after a confirm. Today an admin reverts by editing the team status on the teams page.
- AI plumbing to reuse: `AiProviderService.getResponsesModel(envVar, { useSearchGrounding })` + `getWebSearchTool(envVar, ...)` + `generateText` (see `TeamEnrichmentAiService.enrichTeamViaAI`), with `buildUsageEntry` / `formatUsageLog` from `team-enrichment-cost.ts` for token and USD logging. The per-feature provider override is an env var (`TEAM_ENRICHMENT_AI_PROVIDER` style). The bulk judge fan-out showed that unthrottled AI calls starve the connection pool, so calls go through `p-limit`.
- Cheap website fetching: `BROWSER_REQUEST_HEADERS` in `team-enrichment-http.util.ts` and the 8 s abort pattern in `fetchWebsiteHtml`. That pattern returns only `null` on failure, so the probe needs its own classified result.
- ScrapingDog: `TeamEnrichmentScrapingDogService.fetchCompanyProfile(linkedinHandler)` (company `about`, `tagline`, size). It returns not-found for removed pages. It costs credits and is skipped when `SCRAPINGDOG_API_KEY` is unset.
- Free alive signals already in the DB: `TeamNewsItem.eventDate`, `JobOpening.lastSeenLive` (+ `teamUid`), `TeamActivity.profileUpdatedAt` (member edits only), `PLEventGuest.createdAt` (+ `teamUid`) and `AffinityCompany.lastContactAt`.
- `TeamActivity` is already a model name (profile edit time), so the new table is `TeamActivityScorecard`.
- Existing jobs rely on an in-process "running" flag (team enrichment) or a transaction-scoped advisory lock (closure review, member interest profiles). The repo has no session-level lock helper.

## Goals / Non-Goals

**Goals:**
- One routing path for both sources. Affinity matches and scorecard results both end up as `TeamClosureCandidate` rows, so the review page, confirm, dismiss, reactivate and stats work the same for both.
- The checks that cost money run only for teams the free checks could not settle.
- Every automatic status change can be traced (source, score, evidence, `autoConfirmed`) and undone in one click.

**Non-Goals:**
- No automatic status change while `TEAM_CLOSURE_AUTO_CONFIRM_ENABLED` is not `true`, in any env.
- No scoring of `INACTIVE` teams and no "reopen" detection (a closed team coming back).
- No X/Twitter or Coresignal calls. ScrapingDog is the only paid scrape, and only as AI context.
- No change to the hide rules for `INACTIVE` teams (owned by `team-public-visibility`).

## Decisions

### D1. Data model
`TeamClosureCandidate` adds:
- `source TeamClosureCandidateSource @default(AFFINITY)`, with values `AFFINITY` and `ACTIVITY_SCORECARD`. The migration backfills existing rows as `AFFINITY`.
- `score Int?` (scorecard only).
- `autoConfirmed Boolean @default(false)`.
- A new state value `REACTIVATED` on `TeamClosureCandidateState`, plus `reactivatedAt` and `reactivatedByEmail`.
- System decisions use `reviewedByEmail = 'system'`. Stats tell admin dismissals from system dismissals by that value.

The partial unique index (`teamUid WHERE state = 'OPEN'`) stays, so a team has one open candidate whatever the source. Index `(source, state)` for the list filter and stats.

New `TeamActivityScorecard` (one row per team, `teamUid` unique FK, cascade):
- `score Int?`, null meaning not scored.
- `stage`: `ALIVE_SIGNAL` | `WEBSITE` | `AI`.
- `aliveSignal Json?`, for example `{ kind: 'news', at, ref }`.
- `website Json?`, the probe result: `{ outcome, httpStatus, finalUrl, matchedPhrase }`.
- `consecutiveWebsiteFailures Int @default(0)`.
- `aiSummary String?`, `aiEvidence Json?` (array of `{ kind, strength, url, date, quote }`), `aiModel String?`, `aiUsage Json?`.
- `checkedAt DateTime?`, `aiScoredAt DateTime?`, `claimedAt DateTime?` (lease).
- Indexes: `(score)` and `(checkedAt)`.

- *Why a separate scorecard table, not columns on the candidate*: AC2 needs a percentage for teams that never become candidates, and a team needs exactly one current scorecard.
- *Why `REACTIVATED` instead of moving the row back to `DISMISSED`*: the stats must count reversals of auto-closes. That count is the main safety signal for the 95% rule.

### D2. Affinity auto-confirm
`runReview()` keeps its scan. For each match:
- auto-confirm is enabled and at least one signal has `field = 'dealStatus'` → **auto path**. If the team has an `OPEN` candidate, that candidate becomes `CONFIRMED`; otherwise a new `CONFIRMED` one is created. Either way `autoConfirmed = true` and `reviewedByEmail = 'system'`, and `team.status` becomes `INACTIVE` in the same transaction.
- otherwise → today's open, refresh or skip logic.

The "latest reviewed with the same hash → skip" check comes first in both paths, and it now covers `REACTIVATED`. A reactivated team is therefore never closed again on the same evidence. One cache reset runs after commit when any team changed.
- *Why deal status only*: R1 says "Affinity marks a team inactive". In prod data the closure state lives in the deal status ("Portfolio - Inactive"), and tags are industry labels. A tag keyword hit is weaker and stays in review.
- *Alternative*: auto-confirm only the exact value `Portfolio - Inactive`. Rejected because the keyword list is already the configurable definition of "inactive", and `TEAM_CLOSURE_KEYWORDS` can narrow it per env.

### D3. Stale close
After the scan, any `OPEN` candidate with `source = AFFINITY` whose team was not among this run's matches becomes `DISMISSED`, with `reviewedByEmail = 'system'` and the note `Affinity evidence no longer present`. A scorecard candidate is closed the same way when routing (D7) produces a score below the review threshold, with the note `Activity score fell below review threshold (<score>)`.

### D4. Scorecard pipeline (stages, cheapest first)
A run selects active teams in this order: no scorecard yet, then oldest `checkedAt`. It skips teams with an open candidate from `AFFINITY`, because Affinity already settled them. The steps:
1. **Alive signals (one SQL per signal type, batched over all teams).** Each signal has a window: news `eventDate` ≥ now−180d, `JobOpening.lastSeenLive` ≥ now−60d, `TeamActivity.profileUpdatedAt` ≥ now−180d, `PLEventGuest.createdAt` ≥ now−365d, Affinity `lastContactAt` ≥ now−180d. Any hit sets `stage = ALIVE_SIGNAL`, `score = 5`, records the newest signal and stops there. The windows are constants in one file, not env vars. A team with an alive signal gets no website or AI call.
2. **Website probe** (no alive signal, `website` set): GET with `BROWSER_REQUEST_HEADERS`, a 10 s timeout, redirects followed and at most 512 KB of body read. The outcomes, in order:
   - `DNS_FAILURE` (`ENOTFOUND`) or `CONNECTION_ERROR`
   - `HTTP_GONE` (404/410)
   - `HTTP_ERROR` (5xx)
   - `PARKED`: phrases such as "domain is for sale", "buy this domain", or "parked free"; known parking hosts in the final URL (sedo, dan.com, afternic, godaddy, hugedomains, bodis)
   - `FOREIGN_REDIRECT`: the final registrable domain differs from the team's and is not a known shortener or hosting platform
   - `SHUTDOWN_COPY`: phrases such as "we are shutting down", "has shut down", "sunset", "no longer operating", "ceased operations", "has been acquired by", "farewell", matched whole-word on the visible text
   - `OK`
   
   A failure increments `consecutiveWebsiteFailures`, and `OK` resets it. A 403/429 or bot challenge counts as `OK`-unknown and never as a failure, because the existing enrichment code hits a lot of Cloudflare. The website step on its own never sets a final score. It decides AI eligibility.
3. **AI eligibility**: suspicious (`PARKED`, `FOREIGN_REDIRECT`, `SHUTDOWN_COPY`, or `consecutiveWebsiteFailures ≥ 2`), **or** no alive signal and (`aiScoredAt` null or older than `TEAM_ACTIVITY_RESCORE_DAYS`). A team with no website and no alive signal is eligible under the second rule. Suspicious teams come first, then the oldest `aiScoredAt`, up to `TEAM_ACTIVITY_AI_MAX_PER_RUN`. Concurrency is `p-limit(3)`. A team that is eligible but over the cap keeps its previous score and stays at the front of the queue.

- *Why not AI for everyone*: about 1–2k active teams at roughly $0.02–0.05 per web-search call, every week, buys little. Most teams have news, live jobs or profile edits.
- *Why the website step does not score*: an unreachable site is weak evidence (R-weak in the proposal). Scoring it by rule would push teams to review without anyone reading a source.

### D5. AI scorer
`TeamActivityAiService.score(team, context)` uses provider env `TEAM_ACTIVITY_AI_PROVIDER` (falling back to the global provider), the web-search tool, `temperature: 0.1` and `maxSteps: 3`. The prompt gets the team name, website, LinkedIn and X handles, the short description and the website probe outcome. When the probe was suspicious and a LinkedIn handler exists, it also gets the ScrapingDog `about` / `tagline` / not-found result. The model must return JSON:

```
{ "probabilityInactive": 0-100, "summary": "...",
  "evidence": [{ "kind": "OFFICIAL_ANNOUNCEMENT|ACQUISITION_PRODUCT_DISCONTINUED|ACQUISITION_OPERATING|NEWS_REPORT|WEBSITE_DOWN|PARKED_DOMAIN|SOCIAL_DORMANT|LINKEDIN_INACTIVE|OTHER",
                 "strength": "STRONG|WEAK", "url": "...", "date": "YYYY-MM-DD|null", "quote": "..." }] }
```

The server normalizes the answer before storing it. `strength = STRONG` is kept only for `OFFICIAL_ANNOUNCEMENT` and `ACQUISITION_PRODUCT_DISCONTINUED` items with an `http(s)` URL. Every other item is downgraded to `WEAK`. The score is clamped to 0–100. Parsing reuses the code-fence-tolerant JSON parse style of `parseAIResponse`. On a parse or provider failure the old score is kept, `aiScoredAt` is not advanced, and no candidate is routed (spec: "no score → skip, retry").
- *Why the server re-checks strength*: the auto-close rule must not depend only on the model labelling its own evidence. Requiring a URL makes every auto-close traceable from the back-office.

### D6. Concurrency
- Scorecard run: in a short transaction under `pg_advisory_xact_lock(hashtext('team-activity-scorecard'))`, select the batch and set `claimedAt = now()` on rows where `claimedAt` is null or older than 2 h, creating rows as needed. The network and AI work runs **outside** any transaction. Each team's result is written with a single update that clears `claimedAt`. Two instances never work on the same team, and no transaction is held open during HTTP calls.
- Routing a score (D7) runs in a short transaction under the existing `team-closure-review` advisory lock, so it is serialized with `runReview()`.

### D7. Score routing
`TeamClosureReviewService.routeActivityScore(teamUid, scorecard)`. Let `T_auto = TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD` (95) and `T_review = TEAM_ACTIVITY_REVIEW_THRESHOLD` (50):
- team not `ACTIVE`, or it has an open `AFFINITY` candidate → no-op.
- the score is null → no-op.
- `score > T_auto` and there is a strong evidence item and auto-confirm is enabled → auto path. A confirmed, `autoConfirmed` candidate with `source = ACTIVITY_SCORECARD` and the `score` is created, and the team becomes `INACTIVE`.
- `score ≥ T_review` → open the candidate, or refresh the open scorecard candidate (score, evidence, hash).
- `score < T_review` → stale-close any open scorecard candidate (D3).

The scorecard `evidenceHash` is the sorted strong-evidence URLs plus the website outcome class. A scorecard team whose latest reviewed candidate (`DISMISSED` by an admin, or `REACTIVATED`) was decided within `TEAM_ACTIVITY_DISMISS_COOLDOWN_DAYS` (90) is skipped unless the new hash adds a strong URL it did not have. This stops a dismissed team from coming back every 30 days on reworded AI evidence.

### D8. API (all `AdminAuthGuard`, controller prefix unchanged, Zod via `@abitia/zod-dto`)
- `GET /v1/admin/team-closure-candidates?state&source&page&pageSize`: adds `source`, `score` and `autoConfirmed`. `state` accepts `REACTIVATED`.
- `POST /v1/admin/team-closure-candidates/:uid/reactivate` (body `{ note? }`, 409 unless `CONFIRMED`). In one transaction it sets the team `ACTIVE` and the candidate `REACTIVATED` with the reviewer, then resets the cache.
- `GET /v1/admin/team-closure-candidates/stats` returns `{ [source]: { open, adminConfirmed, autoConfirmed, adminDismissed, systemDismissed, reactivated } }` from one `groupBy`.
- `GET /v1/admin/team-activity-scorecards?q&minScore&sort=score|checkedAt&page&pageSize`: a new controller with its own prefix, kept out of `v1/admin/teams/` (route capture, see the memory note).
- `POST /v1/admin/team-activity-scorecards/run` (`{ teamUid? }` for a single team in env checks) runs regardless of the job flag. With a `teamUid` it runs that team and returns the result (200). Without one it starts a full run in the background and returns 202 `{ started: true }`, because a full run takes longer than the gateway keeps a request open; a second full run while one is active in the same process returns 409. Like every bodiless POST it needs `Content-Type: application/json` because of `ContentTypeMiddleware`.

Static routes (`stats`, `run`) are declared before `:uid` routes in the controller.

### D9. Jobs and config
- `TeamActivityScorecardJob`: `@Cron(TEAM_ACTIVITY_SCORECARD_CRON || '0 6 * * 2')` (Tuesday, the day after the Monday Affinity review), gated by `TEAM_ACTIVITY_SCORECARD_JOB_ENABLED`.
- `TEAM_CLOSURE_AUTO_CONFIRM_ENABLED` is read on every call (not cached), so it can be flipped in config without a code change.
- Thresholds and caps are parsed with bounds and fall back to their defaults on invalid values: 0 < review ≤ auto ≤ 100, cap 0–500.

### D10. Back-office
`pages/teams/closure-review.tsx` gets:
- a Source filter (All / Affinity / Scorecard) next to the state tabs, plus a `Reactivated` tab
- a score chip and the AI summary, with evidence links (strong first) on scorecard rows
- an "Auto" badge on auto-confirmed rows
- a Reactivate button with a confirm dialog naming the team on Confirmed rows
- a Scorecards tab: a table of team, score %, stage, alive signal or website outcome, AI summary and links, and checked / AI-scored times, sorted by score desc, with a name search and a minimum-score filter

The hooks are `useTeamClosureCandidates` (extended) and a new `useTeamActivityScorecards`.

## Risks / Trade-offs

- [The AI marks a live team inactive with a confident score] → Auto-close needs both > 95 and a server-checked strong item with a URL. Reactivate is one click and blocks re-closing on the same evidence. The reactivated count in stats is reviewed before the prod flag goes on.
- [Website false negatives from bot protection] → 403/429 and challenge pages are never failures. A failure must repeat on two runs in a row, and even then it only makes the team AI-eligible.
- [An Affinity deal status that is stale (the team relaunched)] → Reactivate keeps the team active until the Affinity evidence changes. Admins can also fix the Affinity record.
- [Cost drift if many teams lose their alive signals] → The per-run cap bounds AI spend. Usage is logged per call with the team-enrichment cost helpers, and the run log sums it.
- [Long runs on one instance] → The claim lease expires after 2 h, so a crashed instance only delays those teams to the next run.
- [Auto-closing on first enable affects every team already in the Affinity queue (17 on dev)] → Expected under R1. The first prod enable is a PO decision, and the dry-run step below lists the affected teams first.

## Migration Plan

1. The migration adds the enum, the columns (backfill `source = AFFINITY`), the `REACTIVATED` value and the scorecard table. It is additive.
2. Deploy web-api and back-office with every new flag off. Behavior is unchanged except the stale close and the Reactivate action.
3. Feature env `lab-3393`: enable the scorecard job and auto-confirm. Seed one Affinity "Portfolio - Inactive" team, one team with a dead domain, and one with a known shutdown post. Run both `/run` endpoints and check every scenario in the specs and the stats.
4. Dev: scorecard job on, auto-confirm **off**. Let one weekly run fill the scorecards and the queue. Share the counts from `/stats` (no team details) with the PO.
5. Prod: the scorecard job on with auto-confirm off first, the same as dev. Before turning auto-confirm on, run a read-only SQL (via `pln-pg`) that lists the teams the flip would close: open Affinity deal-status candidates and scorecards > 95 with strong evidence. The PO approves. Then set `TEAM_CLOSURE_AUTO_CONFIRM_ENABLED=true`.

Rollback: turn the flags off. Auto-closed teams are listed by `autoConfirmed = true` and can be reactivated one by one, or with a reviewed SQL in the CLAUDE.md dry-run/apply format.

## Open Questions

- Whether the PO wants a Slack or email digest of auto-closes. That is a later Task and needs no change here.
- The final review floor (50) and AI cap (50 per run). Both are config-only.
