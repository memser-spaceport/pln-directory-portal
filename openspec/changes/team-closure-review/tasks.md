# Tasks

Work on the Goal branch `lab-3393` (off `develop`); Task LAB-3397 covers groups 1–4, the back-office page is group 5. Scope test runs to touched suites (`yarn nx run web-api:test --testFile=<path>`); the full web-api suite is red on develop.

## 1. Data model

- [x] 1.1 Add `TeamClosureCandidateState` enum and `TeamClosureCandidate` model (design D1) to `apps/web-api/prisma/schema.prisma` with the `Team` back-relation; create the migration and append raw SQL for the partial unique index `ON "TeamClosureCandidate"("teamUid") WHERE state = 'OPEN'`; verify `prisma migrate dev` applies on the local DB and `\d "TeamClosureCandidate"` shows the partial index
- [x] 1.2 Run `prisma generate` and verify `yarn build:api` compiles

## 2. Detection

- [x] 2.1 Create `apps/web-api/src/team-closure-review/team-closure-signals.ts`: keyword list from `TEAM_CLOSURE_KEYWORDS` with defaults, whole-word case-insensitive matching on `dealStatus` and `tags` (exit date is evidence only), evidence snapshot, normalized `evidenceHash` (design D2/D3); verify with `team-closure-signals.spec.ts` covering keyword hit in deal status, hit in tags, exit date alone not flagged, no match, `undead`-style non-whole-word miss, env override, and hash stability across tag order and `pulledAt` changes
- [x] 2.2 Create `TeamClosureReviewService.runReview()`: under `pg_advisory_xact_lock(hashtext('team-closure-review'))`, load ACTIVE teams with a linked `AffinityCompany`, apply signals, create/refresh/skip candidates per design D3, return `{ scanned, created, refreshed, skippedDismissed }`; verify with `team-closure-review.service.spec.ts` (mock Prisma) covering: flag creates OPEN candidate without touching `Team`; unlinked and INACTIVE teams skipped; existing OPEN refreshed not duplicated; DISMISSED with same hash skipped; DISMISSED with new hash re-flagged
- [x] 2.3 Add `TeamClosureReviewJob` with `@Cron(process.env.TEAM_CLOSURE_REVIEW_CRON || '0 6 * * 1', { name: 'team-closure-review', timeZone: 'UTC' })`, no-op unless `TEAM_CLOSURE_REVIEW_JOB_ENABLED === 'true'`, errors logged not thrown; register module in `app.module.ts`; verify with a job spec asserting disabled → service not called, enabled → called

## 3. Admin review API

- [x] 3.1 Add service methods `list({ state, page, pageSize })`, `confirm(uid, reviewerEmail)` (transaction: OPEN check → 409, `team.status = INACTIVE`, candidate CONFIRMED; then teams cache reset; access level untouched) and `dismiss(uid, reviewerEmail, note?)` (OPEN check → 409); verify service spec cases: confirm sets INACTIVE and keeps `accessLevel`, confirm on DISMISSED → 409 with team unchanged, dismiss keeps team ACTIVE and stores note, cache reset called once on confirm
- [x] 3.2 Add `TeamClosureReviewController` at `v1/admin/team-closure-candidates` behind `AdminAuthGuard` with `GET /`, `POST /:uid/confirm`, `POST /:uid/dismiss`, `POST /run`; Zod DTOs via `@abitia/zod-dto` (`state` enum default OPEN, `pageSize` ≤ 100, `note` ≤ 500); reviewer email from `request.user`; verify controller spec asserting guard metadata on each route, query/body validation returns 422 on bad input (the repo's ZodValidationPipe status), and that the controller prefix sits outside `v1/admin/teams/`, where `AdminTeamsController`'s `GET :uid` would capture it

## 4. AI Search gap

- [x] 4.1 Add `status: { not: TeamStatus.INACTIVE }` to the `where` in `apps/web-api/src/husky/tools/teams.tool.ts` (combined with the existing `OR` search clause); verify with a `teams.tool.spec.ts` asserting the Prisma `where` contains the status filter with and without a search term

## 5. Back-office review page

- [x] 5.1 Add `apps/back-office/hooks/teams/useTeamClosureCandidates.ts` (list by state, confirm, dismiss via `api` with the admin token, as `useTeamsEnrichmentReview` does); verify it type-checks in `nx run back-office:build`
- [x] 5.2 Add `apps/back-office/pages/teams/closure-review.tsx` (+ module scss) per design D8: state filter, evidence table with signal chips, LabOS team link, Confirm closure with confirm dialog naming the team, Dismiss with optional note; rows leave the Open list after an action; add "Closure review" to `TeamsMenu`; verify `nx run back-office:build` and `nx run back-office:lint` pass and the page renders against a local API with a seeded candidate

## 6. Integration checks

- [ ] 6.1 Local end-to-end: seed an ACTIVE team linked to an `AffinityCompany` with `dealStatus = 'Dead'`, call `POST /v1/admin/team-closure-candidates/run`, verify the candidate appears with evidence and the team is still ACTIVE and in `GET /v1/search` (AC1); confirm it from back-office, verify `GET /v1/search?q=<name>` and `GET /v1/teams` omit it for a member (AC2) and `GET /v1/teams/<uid>` returns it for an admin token (AC3); dismiss a second seeded candidate and verify a re-run does not re-open it
- [x] 6.2 Run `yarn nx run web-api:lint` scoped to touched files and all new/touched specs; verify green

## Workflow follow-up

- Before enabling on prod: profile Affinity `dealStatus` / `tags` values read-only (pln-pg), set `TEAM_CLOSURE_KEYWORDS`, add `TEAM_CLOSURE_REVIEW_JOB_ENABLED` / `TEAM_CLOSURE_REVIEW_CRON` to the per-env config in pl-infra-pipeline.
- Deploy to the shared dev env (or a `lab-3393` feature env), call `/run`, confirm + dismiss one candidate each, and attach results to LAB-3397.
- Ask the PO to name the reviewer and confirm the keyword list and interval (ticket open questions).
- Open Goal PR `lab-3393` → `develop`; after merge and prod check, sync specs and archive the change.
