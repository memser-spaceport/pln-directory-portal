# AGENTS.md

## Tech Stack

- Runtime/package manager: Node.js, Yarn `1.22.22` (`packageManager` in `package.json`, `yarn.lock`), Nx `13.9.7`
- Node.js version: the `Dockerfile` (used by the dev, UAT and prod EKS deploy workflows and by `docker-compose.yml`) builds on `node:22.23.4-bookworm` and runs on `node:22.23.4-bookworm-slim` (plus `openssl` and `ca-certificates`). The runtime image contains only `dist/`, production `node_modules` (`yarn install --production`), the Prisma schemas/migrations and `.forestadmin-schema.json`; `tools/docker/check-runtime-deps.js` fails the image build if the bundle requires a package that is not a production dependency, so a package imported by `web-api` at runtime must be in `dependencies`, not `devDependencies` (`prisma` and `patch-package` are in `dependencies` for that reason). `.github/workflows/docker-image-check.yml` builds the image on pull requests that touch the Dockerfile or the dependency set. `.nvmrc` pins the same version (`22.23.4`), `package.json` `engines` requires `>=22.23.4 <23` (Yarn 1 refuses to install on any other Node), and CI (`ci-check-up.yml`) installs Node from `.nvmrc`. Change all three together with the `Dockerfile` `NODE_VERSION`. Run `nvm use` locally.
- Backend: NestJS `9.4.3` (`@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`)
- Frontend: Next.js `15.5.28` with React `18.3.1` (Pages Router, not App Router). `apps/back-office` does not use the Nx Next plugin: its `build` / `serve` targets run the `next` CLI through `@nrwl/workspace:run-commands`, `next.config.js` holds the settings the plugin used to add (`experimental.externalDir` for `libs/*`, the SVGR rule for `{ ReactComponent }` SVG imports), and tests use `next/jest`. The production build writes `dist/apps/back-office` (`.next`, `public`, `next.config.js`, `package.json`), which `next start dist/apps/back-office` serves.
- Data layer: Prisma `4.4.0` + PostgreSQL, Redis (`cache-manager-redis-store`, Bull `4.x`); also MongoDB (`mongodb` driver) and OpenSearch (`@opensearch-project/opensearch`)
- Prisma schema:
  - `apps/web-api/prisma/schema.prisma`: Directory database (`DATABASE_URL`); client in `@prisma/client`; migrations in `apps/web-api/prisma/migrations`
- Language/testing: TypeScript `4.7.4` (locked; `^4.3.5` in `package.json`), Jest `27.2.3` with `ts-jest` `27.1.5`, `@types/node` `16.11.7`
- API/schema tooling: `@ts-rest/*` `3.19.3`, Zod `3.19.0`, `nestjs-zod`
- Observability/analytics: Sentry (`@sentry/node`), OpenTelemetry, PostHog (`posthog-node`)

## Directory Map

- `apps/web-api`: NestJS API service
- `apps/web-api/src`: domain modules (`members`, `teams`, `projects`, `deals`, etc.), controllers, services, guards, interceptors
- `apps/web-api/src/job-openings`: The crawler ingest writes pay and equity only for crawler-owned rows. See `openspec/specs/job-openings-ingest/spec.md`.
- `apps/web-api/src/app.module.ts`: central Nest module composition and global middleware/interceptor/filter wiring
- `apps/web-api/prisma`: Prisma schema (`schema.prisma`), migrations, seeds, fixtures
- `apps/web-api/src/team-viewers`: F1 "Who viewed your team" (LAB-3504, LAB-3534): the viewers API for the team's members and directory admins, the F1 email, its cron and its service route.
- `apps/web-api/src/new-roles-email`: J3 "New roles for you" (LAB-3505): the Job Aspirant activation email, its matching, cron and service route.
- `apps/web-api/src/member-invites`: the signed-in member's reusable invite link. The `MemberInviteCode` table stores the public code, not a session or a URL.
- `apps/web-api/src/scripts`: one-off `ts-node` scripts run through the `api:*` scripts in `package.json` (imports, seeds, backfills, exports)
- `apps/web-api/src/cli.ts`: `nest-commander` CLI entry (commands in `src/commands`; built by the `web-api:build-cli` target)
- `apps/web-api/docs`: API docs (data model, deployment guide, testing guidelines)
- `apps/back-office`: Next.js admin app
- `apps/back-office/pages`: Next.js Pages Router routes (UI routes + `pages/api/*` endpoints)
- `apps/back-office/components`: shared UI components
- `apps/back-office/screens`: feature-level UI composition
- `apps/back-office/hooks`: React Query hooks and data access wrappers
- `apps/back-office/utils/services`: API client wrappers used by hooks/screens
- `apps/back-office-e2e`: Cypress end-to-end tests for back-office
- `libs/contracts`: shared contracts and schemas used across apps
- `libs/ui`: shared UI component library
- `libs/*/data-access`: shared typed data-access packages per domain (`funding-stages`, `industry-tags`, `locations`, `members`, `membership-sources`, `projects`, `shared`, `skills`, `teams`, `technologies`)
- `libs/airtable`: Airtable data models used by `web-api` (Airtable service and the `api:migrate-airtable-data` migration)
- `docs/`: product and engineering docs (feature notes, deployment, guidelines, database schema)
- `lambda/`: AWS Lambda functions (`lambda-opensearch-sync`)
- `data-sync/`: SQL queries for the data sync tool
- `email-templates/`: email template JSON files
- `patches/`: `patch-package` patches applied on `postinstall`
- `tools/generators`: Nx workspace generators
- `workspace.json`: Nx project list (Nx 13 layout); each project has its own `project.json`

## Build, Lint, Test, Run

- Install: `yarn install`
- Start backend (dev): `yarn nx serve web-api`, or `yarn start:api` (same target with a larger Node stack and heap: `--stack-size=4000 --max-old-space-size=4096`). The API listens on `PORT` (default `3000`).
- Start frontend (dev): `yarn nx serve back-office`, or `yarn start:back-office` (port `4201`)
- Type-check backend: `yarn typecheck:api` (`tsc --noEmit` on `apps/web-api/tsconfig.build.json`)
- Lint backend: `yarn nx run web-api:lint`
- Lint frontend: `yarn nx run back-office:lint`
- Test backend: `yarn nx run web-api:test`
- Test frontend: `yarn nx run back-office:test`
- Build backend: `yarn nx build web-api`
- Build frontend: `yarn nx build back-office`
- Build (default project): `yarn build` runs `nx build` with a larger Node stack and heap; with no project name it builds `web-api` (`defaultProject` in `nx.json`). The `Dockerfile` uses this command.
- Sync local database to the main schema: `yarn api:prisma-sync` (`prisma generate` + `prisma db push` on `schema.prisma`; it does not create a migration file, so a schema change still needs a migration, see rule 14)
- Create a migration (dev): `yarn nx run web-api:migrate-dev` (`prisma migrate dev` on `schema.prisma`)
- Seed the database: `yarn nx run web-api:seed` (`apps/web-api/prisma/seed.ts`)
- Full local check: `yarn check:local` (`nx workspace-lint`, `nx format:check`, then `nx affected` lint, test with coverage, and build)
- Production start: `yarn start:prod` (runs `dist/apps/web-api/main`); `yarn start:migrate:prod` runs `prisma migrate deploy` first
- One-off scripts: `yarn api:<name>` (for example `api:seed-feed`, `api:backfill-ai-app-views`); see `package.json` for the full list

## Architecture Notes For Agents

- Prefer shared contracts/types from `libs/contracts` over redefining request/response shapes.
- Backend is modular by domain; keep new functionality inside an existing domain module or a new isolated module.
- MCP tools live in one list, `McpToolCatalog` (`apps/web-api/src/mcp/mcp-tool-catalog.ts`). The MCP server and the LabOS in-app agent both read it. Add a new MCP tool there; `mcp-tool-catalog.spec.ts` pins the tool names per test role. The MCP server plans tools with `catalog.plan` (RBAC, connection scopes, admin caps). The LabOS agent uses `catalog.forApp` (RBAC and admin caps only).
- **LabOS intro drafts:** Keep agent-only `draft_intro` out of `McpToolCatalog`. Reuse `IntroRequestsService.findEligibleRequester` and `findAgentTargetName`. The agent lookup hides `INACTIVE` teams. C3 uses `requireTarget` and `requireVisibleTeam`. C1 validates the optional `introDraft` target before the stream. Use draft text only in the current turn. Never cache, store or log that text. `AnswerOverride` adds `INTRO_DRAFT_LINE` only when the stream returns a draft card. The card prompt keeps the draft target and the facts of the current text. The `draft_intro` description and the card prompt share `DRAFT_FACTS_RULE` (LAB-3367 Q1, s4): facts about the member come only from the member's message or their LabOS profile, in their words. In a turn with no draft, `AnswerOverride` removes `INTRO_DRAFT_LINE` and its forms (`INTRO_DRAFT_LINE_FORMS`, curly apostrophe, balanced `**line**` or `__line__`; the longest form goes first, and a partial form at the end is held) from the model text (F6, t7b). Held text counts in `partialAnswer` (t7a). When the draft line turns on, only held marks (`*`, `_`) stay (u4). An empty answer gets `NO_CHANGE_LINE` and stores `''` (t1). With `reservedReply`, hold a first text with no letter or digit; drop it when a line was removed, and then the turn counts as empty (G3). `DRAFT_LIMITS_RULE` follows `DRAFT_FACTS_RULE` in both prompts (G8). The `draft_intro` description names `get_my_profile` or `list_my_experiences` only when available (t3). A name without a turn target gets an @mention request.
- **LabOS previous reply (LAB-3367):** `lastAnswerTurn` checks explicit previous-reply phrases when a card waits. Omit the draft tool, card text and intro hints from a normal answer edit. Use `withoutIntroHints` to remove page and mention hints. Treat the fixed clarification as an unknown reply. If the reply is unknown, return the fixed clarification only for a change request. "Was cut off" and "update" are not change requests. Negated draft words do not name the draft. A keep or leave clause ends at a line break, a bracket, a dash, words such as "the same" or "untouched", or "and" plus a change verb (s1). Draft edit constraints such as "keep the intro short" and "do not make the draft longer" still name the draft; "don't make a new draft" does not (s2). Treat "what you said" after a content verb as draft content unless "to" or a revision verb comes between them in the same sentence or line (s3). A pasted text ("shorten this: <text>", 4 or more words, no draft word, no edit start such as "add" or "the name is", no small first letter, u1) gets no draft tool or card, with any reply; "shorten this draft: ..." and "edit this: add my PS to it" keep the draft path (t2). After "keep the draft and", only answer change verbs name the answer (t5); "exactly", "then", "only", "make only your" "add ... to your last answer" and "remove ... of / from your last answer" also end the keep clause, and a keep clause or "don't make the draft now / yet" protects the draft also after the draft line (Group A, u3). "add your last answer to it" and "add a line from your last answer" stay draft edits. A failure statement such as "was cut off" asks for recovery, not a change (t4). Only a real draft turn can set the fixed draft line. Keep "make it shorter" and "add that answer to the draft" on the draft path. An answer turn with a card uses only the mention context, plus the page for "this team / member / story / job / page", and adds fixed turn rules (`CARD_OPEN_RULE`, `PASTED_TEXT_RULE` or `PREVIOUS_REPLY_RULE`) through `latestReplyTurn.answerInstructions` (G1, G4). After a failed reply that is not known, omit the `Previous reply` line and the chat history (`omitHistory`, also in the tail), drop `draft_intro` with or without a card, and add `ASK_AGAIN_RULE`; recovery words only get `ASK_WHAT_LINE` (G7, w1). A pasted text never gets the page context (w2). The intro page context never goes to these turns. All intro hints share `INTRO_REASON_RULE` (G8). The stored draft line goes to the prompt as `an intro draft card` (G3). A keep clause with a change word right after the draft line gets `WHICH_REPLY_LINE` (v1). With no change word and no failure word, it gets `DRAFT_CARD_REPLY_LINE` (Oleg item 4).
- **C1 answer rules:** `LAST_ANSWER_RULES` goes through `answerInstructions` to the answer call and continuation only. Use short phrases without prompt fields or tool names. A new fact requires a tool result. If no tool supplies it, ask the model to say it does not have the fact. Keep C1 options out of AI search. Do not edit `apps/web-api/src/utils/ai-prompts.ts` for these rules.
- **C1 cache and errors:** The `latestReplyKey` uses `latestReplyCacheKey(memberUid, threadId)`, not the raw thread ID. Read and clear before the stream. Write before close if the turn completes. Clear again after a cancel during the write. Use the same one-second timeout for each step. The read and clear share one timeout. These operations do not lock concurrent turns or cancel Redis commands. The C1 controller cancels the stream on client disconnect. Do not write a thread summary after Stop. Use `logSafeError` in the Husky path and C1 controller. For SDK errors with model input in `message`, log only `name` and a known `toolName`. After the headers, call `res.destroy()` without an error argument.
- LabOS agent page context (LAB-3302, `apps/web-api/src/labos-agent/labos-agent-page-context.ts`): the team page reuses `TeamsService.assertTeamVisibleToViewer` and the job page reuses `JobOpeningsQueryService.getJobOpening`, so the agent reads only what the page shows; every hidden case is a 404. Put only public fields in the prompt context (no email, handles, Telegram, `jobReferEmail` or viewer-gated fields). The `profile` page reads the own member from the session, never from the body. The `events` page (LAB-3500) is one sentence with no lookup: it points IRL event questions to the existing `getIrlEvents` tool and never says the agent read the full Events page. Do not add an event tool or event rows for it.
- **LabOS intro targets and facts (LAB-3367 B2, B3, B4):** `labos-agent-intro-target.ts` has the text checks. `chosenChip` is the one strict rule that makes a chip the only target (X2): the message starts with the request, the recipient ("this team" or the @name right after "to") comes next, then only the end or one sentence with the reason, no negation, no page name or page word ("the member"). Do not grow its word lists: each other ask with a chip is unclear and keeps the chip AND the page (`both`, `unclear`, D1), but only on a page and when the ask names no other recipient (`namesOtherRecipient`, B7); on Home it keeps nothing. Never write a prompt line that the member asked for an intro to a chip that they did not choose. Keep the targets under `introTargetKey(memberUid, threadId)` in `LabosAgentProposalStore` (types, uids, page uids, marks; 10-minute TTL) until the turn ends with a draft (`TransformStream` flush, so Stop keeps them) or a request names the page (`keptTargetUse`, X1, R1). A search, a cancel, another name or a visit of another page pauses them: no draft for them then, and `both` after it. While a target is kept, never make the page the only target unless a request names the page. Do not read a list of reason words. A bare "add that" right after the draft line gets `ADD_THAT_LINE`. A card revision with a new experience claim gets `ADDED_CLAIM_TEXT`, except an own fact of the member (`claimsAreOwn`: earlier claim sentences under `ownClaimsKey`, 24 hours, or the LabOS profile). Each of these cache steps goes through `threadCache` (1 second, fixed log line).
- LabOS agent draft revision (LAB-3367): “A brief revision request that does not name your last answer revises this draft.” A stopped C1 turn writes no thread summary.
- LabOS agent answer counts (LAB-3297): `toolCount`, `usedWebSearch` and `sourceCount` at the end of the C1 body come from `answerCounts` (`apps/web-api/src/labos-agent/labos-agent-answer-counts.ts`), passed as `HuskyAiService` option `turnFields`. Counts and booleans only. `turnFields` fields replace the tail fields with the same key: the agent also sends `sources` there, with only web pages that are not the app itself (web app origin, `*.os.pl.xyz`) and not in `sourceRefs` (`webSources` in `apps/web-api/src/labos-agent/labos-agent-sources.ts`, LAB-3362 D2), and counts those. AI search passes no `turnFields`; keep its body unchanged.
- LabOS agent @mentions (LAB-3318): `GET /v1/labos-agent/mentions` (C4) lives in `apps/web-api/src/labos-agent/labos-agent-mentions.ts`; C1 `mentions` reuse the S5 row functions in `labos-agent-page-context.ts` (`memberPageRow`, `teamPageRow`, `newsStoryRow`), so a mention reads only what the page shows. The LAB-1277 rank tiers live once in `apps/web-api/src/members/member-search-relevance.ts` (`searchRelevanceScore`); `MembersService.calculateSearchRelevanceScore` and C4 both call it. Do not copy the tiers.
- Husky stream text parts (LAB-3362 D3): `streamAnswer` in `apps/web-api/src/husky/husky-ai.service.ts` joins the text before and after a tool call with `textPartBreak` (`apps/web-api/src/husky/text-parts.util.ts`, a blank line `\n\n`). A single `\n` renders as a space in markdown. Do not add breaks between the deltas of one text part.
- LabOS agent access (LAB-3344, D1 option A): only `LabosAgentAccessService.isEnabled` decides who sees the agent. Outside production every live member is on. On production a member needs `labos_agent.use` (`LABOS_AGENT_PERMISSIONS.USE`), direct or through the `labos_agent_pilot` policy (`LABOS_AGENT_POLICY_CODE`). Admins grant it with the existing access-control-v2 admin routes. Do not add a guard or a new endpoint for it.
- LabOS agent news links (LAB-3362 D1): a news `sourceRefs` link in the agent C1 body is `/?news=<uid>`. The tool results keep `/home?news=<uid>` (the `[NewsLink]` marker and the news tool JSON `url` in `apps/web-api/src/mcp/mcp-news-tools.ts`), so a cited Home URL folds into the news ref. The agent rewrites only its `sourceRefs` in `turnFields` (`newsLinkFields`, `withNewsStoryLinks` in `apps/web-api/src/labos-agent/labos-agent-news.tools.ts`). MCP clients and AI search keep their links.
- Activation emails (LAB-3506, LAB-3504): every activation email goes through `ActivationEmailService.send`, which applies the skip rules, the 90-day cap, the shared footer ("Manage preferences" and "Unsubscribe"), the List-Unsubscribe headers and the `activation-email-sent` event. Do not send an activation email around it. F1 (`team-viewers`) reads viewers from `TeamPageViewDay` (LAB-3507) with the SQL in `TeamViewersService.viewerRows` (directory admins are dropped after it with `directoryAdminMemberWhere`, the Prisma twin of `isDirectoryAdmin`); the viewers page and the email share it and the `roleMixLabel` formatter. F1 reads the last `TEAM_VIEWERS_WINDOW_DAYS` (14) days and goes to teams with `F1_MIN_VIEWERS` (5) viewers or more (LAB-3534 R8); the email's "in the last 2 weeks" comes from the same constant. F1 is not a profile prompt (`profilePrompt: false`). Env: `ACTIVATION_F1_ENABLED`, `ACTIVATION_F1_CRON`, `ACTIVATION_F1_TEAM_UIDS`, `ACTIVATION_F1_INACTIVE_DAYS` (leave unset until `lastSeenAt` has been collected for that many days), `TEAM_VIEWERS_PAGE_ENABLED`; `ACTIVATION_EMAIL_DRY_RUN` and `IS_EMAIL_ENABLED` still apply. J3 (`new-roles-email`) matches new roles to a Job Aspirant's saved roles, interest and applications of the last 90 days: same category, then a title-word score with the For You tokenizer and prefix rule (`job-openings-for-you-match.ts`; generic job nouns in `J3_GENERIC_TITLE_STEMS` count only alone), ranked by score then newest; when at least 2 distinct signal roles share a place (`location` trimmed, lower case; remote entries from `J3_REMOTE_LOCATION_WORDS` are no place), only matches there, remote ones (also work mode `remote`/`distributed`) and ones without a location stay (LAB-3535; role views are not stored, so the signal is the same); its send delay and limits are constants in `new-roles-email.constants.ts`; env: `ACTIVATION_J3_ENABLED`, `ACTIVATION_J3_CRON`.
- Frontend data fetching should flow through `hooks/*` + `utils/services/*`, not directly in page components.
- Because this frontend is Next Pages Router, add routes under `pages/*` and API handlers under `pages/api/*`.

## Agent Rules

1. **[Shared]** Avoid `any` by default; allow `any` only for documented edge cases where a safe type is impractical or breaks required behavior.
2. **[Shared]** Keep domain boundaries intact: place code in the matching feature/module directory instead of cross-feature utility dumping.
3. **[Backend | NestJS]** Add new backend features as Nest modules (`*.module.ts`) with clear controller/service/provider separation.
4. **[Backend | NestJS]** Keep controllers thin; put business logic in services and data access in Prisma/repository layers.
5. **[Backend | NestJS]** Validate inputs at boundaries using DTO/schema validation; never trust raw request payloads.
6. **[Backend | NestJS]** Standardize failures with Nest exceptions (`BadRequestException`, `NotFoundException`, etc.); never throw plain strings.
7. **[Backend | NestJS]** Reuse existing guards/interceptors/filters for auth, metrics, caching, and error logging before adding new global behavior.
8. **[Frontend | NextJS]** Use the Next Pages Router convention (`apps/back-office/pages/**`); do not create App Router files (`app/**`) in this project.
9. **[Frontend | NextJS]** Put page-level composition in `screens/**`, reusable UI in `components/**`, and data hooks in `hooks/**`.
10. **[Frontend | NextJS]** Route API calls through `utils/services/**` and React Query hooks; avoid inline fetch logic in page components.
11. **[Frontend | NextJS]** Keep naming consistent: React components `PascalCase`, hooks `useXxx`, and service/query key files grouped by feature.
12. **[Frontend | NextJS]** Handle API errors explicitly in hooks/services and surface user-safe messages in UI; do not silently swallow failures.
13. **[Shared]** Do not duplicate constants/enums; extend feature `*.constants.ts` files or shared contracts instead.
14. **[Backend | Prisma]** Any schema change in `schema.prisma` must include a migration and regenerated Prisma client artifacts.
15. **[Frontend | NextJS]** Keep server-only secrets out of browser code; expose only explicit `NEXT_PUBLIC_*` variables when needed.
16. **[Backend | Domain naming]** Use module/entity names that match the persisted domain model. If the table/entity is `JobOpening`, use `job-openings` module/contracts/routes unless a migration/rename is explicitly in scope.
17. **[Backend | API routes]** Keep REST paths aligned with domain module names (for example, `/job-openings` for JobOpening resources). Avoid introducing parallel aliases unless backward compatibility is explicitly required.
18. **[Backend | API consistency]** Default list endpoints to `page` + `limit` query params and `{ page, limit, total, items }` responses. Use cursor pagination only when explicitly requested or when offset pagination is clearly unsuitable.
19. **[Backend | Grouped lists]** For grouped list endpoints, keep the same pagination envelope (`page`, `limit`, `total`) and use a domain-specific collection key (for example, `groups`) only when required by existing contracts.
20. **[Backend | Prisma/DB query design]** For joins, filtering, sorting, and pagination, evaluate DB-level execution first. Choose between Prisma relations/aggregations and application-layer processing per case, prioritizing correctness, readability, and scalability for expected data volume.
21. **[Backend | Prisma vs raw SQL]** Prefer Prisma query APIs over raw SQL. Use `queryRaw` only when Prisma cannot express the required query efficiently or clearly; if used, document why and keep SQL minimal and parameterized.
22. **[Backend | Prisma schema modeling]** When a feature depends on cross-entity filtering/sorting/grouping, consider explicit DB relations and indexes during design. If relation is intentionally omitted, document tradeoffs and expected scale limits in the PR description.

## Keep This File Current

When a PR changes the stack (runtime or framework versions, package manager, scripts, Prisma schemas, test or lint tooling, folder conventions), the same PR updates this file. The Horizon build agent follows this rule, and its review checks it. A weekly check compares this file with the code and opens a doc-only PR when they drift apart.

## OpenSpec

A PR that changes how a module works must update that module's spec at `openspec/specs/<capability>/spec.md` in the same PR.
If that spec does not exist yet, the PR creates it.
This applies to agent PRs and to human PRs.
A PR that does not change module behaviour (refactor, styles, tests, or docs) does not need a spec change.
Archive the matching change under `openspec/changes/` in that same PR, so `openspec/specs/` updates when the code merges.
