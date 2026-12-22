# AI Apps (PL Infra)

> Status: **POC / happy-path only.** Lives under the PL Infra navigation hub.

PLN members "vibe-code" a small web app locally with an AI assistant (Claude Code, Cursor, …) and have the agent deploy it to the PLN **sandbox runner**. The backend tracks every app and its deploy status so PL Infra users can browse and open the live apps from a dashboard (UI built later, in `pln-directory-portal-v2`).

## User flow

1. A member with `ai_apps.write` opens the AI Apps dashboard and downloads the **starter kit** ZIP. The kit carries **no token**.
2. They unzip it into their AI coding tool and describe what to build. The agent edits files under `app/`, reusing the bundled **PL Design System** (`pl-design-system/`) for on-brand UI instead of hand-rolling components.
3. When ready, the member says "deploy". Before the **first** deploy the agent proposes a human-friendly **name** and short **description** for the app and waits for the member to approve (or revise) them — kits ≥1.5, see "Editable metadata & one-pager PRD" below. The agent has no stored token, so it **starts a LabOS connect session**, gives the member a link + confirmation code to open and approve, then polls until it receives a **short-lived deploy token**.
4. The agent packages `app/` and POSTs to our deploy endpoint with that short-lived token. The backend proxies the deploy to the sandbox runner, stores the result, and the app shows up on the dashboard with its live URL. After the first successful deploy the agent offers an optional **one-pager PRD**; if the member wants one, the agent drafts it, gets approval, and saves it through the metadata endpoint — no redeploy.
5. **Apps that need runtime secrets** (API keys etc.) take a detour: instead of deploying, the agent registers a **draft** (same upload + the required env var *names*), then hands the member a LabOS link. The member enters the secret *values* there and clicks **Deploy** — see "Draft apps & runtime secrets" below.

## Architecture

The end-to-end flow, with the **auth credentials and their lifetimes** called out (kit = no token, connect session ≈ 10 min, deploy token ≈ 60 min):

```mermaid
sequenceDiagram
    autonumber
    actor M as Member (LabOS browser)
    participant AG as AI agent (local)
    participant API as web-api /v1/ai-apps
    participant S3 as S3 bucket
    participant RUN as Sandbox runner

    Note over AG,API: 1 — Download starter kit (carries NO token)
    AG->>API: GET /starter-kit/download (member JWT, ai_apps.write)
    API-->>AG: starter-kit.zip (instructions, design system, app/)

    Note over AG,API: 2 — Start connect session (no auth)
    AG->>API: POST /connect { clientName }
    API->>API: create AiAppConnectSession (PENDING)
    API-->>AG: sessionId, userCode, connectUrl, pollToken, expiresAt
    Note over API: PENDING session — TTL approx 10 min (the approval window)

    Note over M,API: 3 — Member approves in LabOS (member JWT)
    M->>API: GET /connect/:uid (display info, no secrets)
    M->>API: POST /connect/:uid/approve
    alt has ai_apps.write
        API->>API: mint deployToken (TTL approx 60 min), status APPROVED
        API-->>M: Connected — CONNECT_APPROVED audited
    else missing permission
        API->>API: status DENIED
        API-->>M: no access — CONNECT_DENIED audited
    end

    Note over AG,API: 4 — Agent collects the short-lived token
    loop every pollIntervalSec until decided or expiresAt
        AG->>API: POST /connect/poll { pollToken }
        API-->>AG: PENDING | APPROVED (+deployToken, deployTokenExpiresAt) | DENIED | EXPIRED
    end
    Note over AG: deployToken kept in agent memory only — never written to disk

    Note over AG,RUN: 5 — Deploy (deployToken in x-app-token header)
    AG->>API: POST /deploy + multipart app.zip (header x-app-token: deployToken)
    API->>API: AiAppTokenGuard checks token APPROVED and unexpired, then upsert AiApp (DEPLOYING)
    Note over API: url {appId}.{AI_APPS_APP_DOMAIN} computed and stored up front
    API->>S3: upload apps/{appId}/{deploymentId}/app.zip
    API->>API: new attempt (deployAttemptId, deployPhase queued), queue Bull job ai-apps-deploy
    API-->>AG: 202 AiApp record (DEPLOYING) + statusEndpoint + pollIntervalSec

    Note over API,RUN: background deploy job (any API replica; resumes after a restart)
    API->>RUN: POST /deploy { s3Key } (header x-runner-token: server secret), phase building
    alt 200 OK
        RUN-->>API: { port }
        API->>API: status READY
    else 504, no response, or request timeout
        API->>RUN: poll GET /v1/projects/default/deployments?appId (record for this deploymentId)
        RUN-->>API: record success / failed
        API->>API: success → READY, failed → ERROR
    end

    loop every pollIntervalSec until READY or ERROR
        AG->>API: GET /:uid/deployments/:deploymentId (x-app-token)
        API-->>AG: status, phase, notes, failureStream, stale
    end

    Note over AG,API: within the approx 60 min window the agent may redeploy reusing deployToken. On 401 (expired) it reconnects from step 2 to mint a fresh token
```

The agent only ever holds a **short-lived deploy token** it obtained through the connect flow — it ships the app ZIP to us and we handle the rest. **AWS credentials and the runner token both stay server-side**: the backend uploads the ZIP to S3 (reusing `AwsService`, the same uploader as member images) and calls the runner. The S3 key is derived as `apps/<appId>/<deploymentId>/app.zip`, and the app is served at `https://<appId>.<AI_APPS_APP_DOMAIN>` (`<appId>.os.pl.xyz` on Prod; the value must match the runner's `DEFAULT_DOMAIN_SUFFIX`).

## Connect flow (deploy auth)

The starter kit no longer ships a long-lived token. When the agent needs to deploy, it runs a device-authorization–style handshake so the credential is short-lived and minted only after the member proves `ai_apps.write` in LabOS:

1. **Start** — the agent POSTs `/v1/ai-apps/connect` (no auth). The backend creates an `AiAppConnectSession` (`PENDING`, ~10 min TTL) and returns `sessionId`, a human-readable `userCode`, a `connectUrl` (the LabOS approval page), a secret `pollToken`, and `pollIntervalSec`.
2. **Approve** — the member opens `connectUrl` in LabOS (`/pl-infra/ai-apps/connect?session=<sessionId>`), signs in, confirms the `userCode` matches what the agent shows, and clicks **Approve**. The page calls `POST /v1/ai-apps/connect/:uid/approve`. The handler resolves the member and checks `ai_apps.write`: on success it mints a short-lived `deployToken` (~60 min) bound to the session (`APPROVED`); without the permission it marks the session `DENIED`. Both outcomes are written to the audit log (`CONNECT_APPROVED` / `CONNECT_DENIED`).
3. **Collect** — the agent polls `POST /v1/ai-apps/connect/poll` with its `pollToken`. While `PENDING` it keeps polling; on `APPROVED` it receives the `deployToken` (+ `deployTokenExpiresAt`); on `DENIED`/`EXPIRED` it stops. Polling an `APPROVED` session keeps returning the same `deployToken` until it expires, so kits ≥1.17 (LAB-2784) tell an agent whose polling was interrupted to re-poll with the `pollToken` it already holds and start a new session only on `expired`/`denied` or an already-expired `deployTokenExpiresAt` — the member doesn't approve twice. Don't make the poll consume the token on first read (`ai-apps-connect-poll.spec.ts`).
4. **Deploy** — the agent uses the `deployToken` in `x-app-token` for `POST /v1/ai-apps/deploy`. It may redeploy until the token expires; afterwards it reconnects to mint a new one.

The `pollToken` and `deployToken` are held in agent memory only and never written into the kit, so the starter-kit folder grants nothing on its own.

## Endpoints

| Method | Path                              | Auth                         | Permission        | Purpose |
|--------|-----------------------------------|------------------------------|-------------------|---------|
| GET    | `/v1/ai-apps`                     | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` | List apps with owner + status (excludes `DELETED`, and private apps the requester may not view — see "Per-app access") |
| GET    | `/v1/ai-apps/events`             | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` | Event log (audit feed); `?appUid=` to scope (403 for a private app the requester may not view), `?limit=` (default 100, max 500). The unscoped feed leaves out events of private apps the requester may not view |
| GET    | `/v1/ai-apps/access-check`       | none on the route — a matching public `path` is served first; otherwise the handler validates the session like `UserAccessTokenValidateGuard` (Bearer **or** `authToken` cookie) | checked in service | Per-app decision for a deployed app's auth sidecar: `?appId=&method=&path=` → 200 (`reason: 'public'` for a public path) / 401 / 403 `{ reason: 'permission' \| 'private' }` (see "Per-app access" and "Public endpoints") |
| GET    | `/v1/ai-apps/me`                 | `UserAccessTokenValidateGuard`+`RbacGuard` (Bearer **or** `authToken` cookie) | `ai_apps.read`/`write` | Member context for deployed apps: the signed-in member's public identity, roles and permissions (see below) |
| GET    | `/v1/ai-apps/:uid`               | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` | Single app detail (403 for a private app the requester may not view) |
| GET    | `/v1/ai-apps/:uid/access`        | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Access mode + whitelist: `{ access, directLinkGateReady, members: [{ uid, name, image, addedAt }] }` |
| PUT    | `/v1/ai-apps/:uid/access`        | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Replace the access mode and whole whitelist: `{ access: 'OPEN' \| 'PRIVATE', memberUids: string[] }` (max 200); 400 names uids that aren't members with AI Apps access |
| GET    | `/v1/ai-apps/:uid/public-paths`  | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Public path patterns: `{ publicPaths, publicPathsGateReady }` |
| PUT    | `/v1/ai-apps/:uid/public-paths`  | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Replace the whole list: `{ publicPaths: string[] }` (`[]` clears); 400 whose `message` names each invalid pattern and why; audited as `PUBLIC_PATHS_UPDATED` when it changes |
| GET    | `/v1/ai-apps/:uid/access/candidates` | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Member name search for the whitelist picker (`?search=`, 10 results) with `hasAiAppsAccess` + `alreadyAdded` flags |
| POST   | `/v1/ai-apps/:uid/owners` | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + owner/directory-admin (checked in service) | Add a co-owner: `{ memberUid }`. Returns `{ owners }`. An app admin who is added as an owner loses the admin row |
| DELETE | `/v1/ai-apps/:uid/owners/:memberUid` | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + owner/directory-admin (checked in service) | Remove an owner. At least one owner must remain. Removing the primary owner promotes the oldest eligible co-owner |
| GET    | `/v1/ai-apps/:uid/events`        | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` | Full event/status history for one app (404 if app missing, 403 if private and not viewable) |
| GET    | `/v1/ai-apps/:uid/live`          | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` | Liveness probe: one server-side reachability check of the app URL → `{ live }`; gateway timeouts AND 404 count as down (the ingress 404s until a first deploy's route is ready). The LabOS detail page polls it so the iframe never shows a raw gateway/404 error |
| PATCH  | `/v1/ai-apps/:uid`               | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.write`   | Edit display metadata (`name`/`description`/`prd`) without redeploying; JSON **or** multipart (`file` = Markdown/HTML PRD, stored in S3) |
| POST   | `/v1/ai-apps/:uid/prd`           | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.write`   | File-only PRD upload from the LabOS dashboard (multipart `file`, `.md`/`.html`) — no redeploy |
| PATCH  | `/v1/ai-apps/:uid/agent`         | `AiAppTokenGuard` (`x-app-token`) | — (token = member, **owner only**) | Agent metadata edit: JSON `{ name?, description?, prd? }`; how the starter kit saves approved names/descriptions and one-pager PRDs |
| GET    | `/v1/ai-apps/:uid/logs/build`    | `AiAppTokenGuard` (`x-app-token`) | — (token = member, **owner only**) | Build logs (Docker/Kaniko image build) proxied from the runner's CloudWatch endpoint — every build inside the window unless `?deploymentId=` narrows it; `?limit=`, `?sinceMinutes=`, `?nextToken=`, `?deploymentId=` |
| GET    | `/v1/ai-apps/:uid/logs/runtime`  | `AiAppTokenGuard` (`x-app-token`) | — (token = member, **owner only**) | Runtime logs (app pod stdout/stderr) — every deployment inside the window unless `?deploymentId=` narrows it, so a redeploy never hides the previous pods' output; same query params |
| GET    | `/v1/ai-apps/:uid/build-logs`    | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Dashboard build logs (member JWT): same runner logs as `/logs/build` for the app's creator OR a directory admin — debug any app from LabOS without a deploy token; same query params |
| GET    | `/v1/ai-apps/:uid/runtime-logs`  | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Dashboard runtime logs (member JWT): same runner logs as `/logs/runtime` for the app's creator OR a directory admin; same query params |
| POST   | `/v1/ai-apps/:uid/feedback`      | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` | Submit free-text feedback on an app (multiple entries per member allowed) |
| GET    | `/v1/ai-apps/:uid/feedback`      | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | All feedback for one app, newest first, with submitter info |
| PATCH  | `/v1/ai-apps/:uid/feedback/:feedbackUid` | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.read`/`write` + creator/directory-admin (checked in service) | Set the shared review status: `{ status: 'NEW' \| 'VIEWED' \| 'IMPLEMENTED' }` |
| GET    | `/v1/ai-apps/:uid/agent/feedback` | `AiAppTokenGuard` (`x-app-token`) | — (token = member, **owner only**; a deployment key only for its own app, prod or preview) | Agent feedback list: every row, newest first, stored HTML `text` verbatim (screenshots are `<img>` links) + `member { uid, name, image }`; optional `?status=` (case-insensitive, 400 otherwise); not paginated |
| PATCH  | `/v1/ai-apps/:uid/agent/feedback/:feedbackUid` | `AiAppTokenGuard` (`x-app-token`) | — (same scope as the agent list) | Agent status update: `{ status: 'VIEWED' \| 'IMPLEMENTED' }` (`NEW` → 422 from the validation pipe; reopening is member-only); 404 for a row of another app |
| GET    | `/v1/ai-apps/starter-kit/download` | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.write`   | Stream the starter-kit ZIP (no token inside) |
| GET    | `/v1/ai-apps/starter-kit/version` | none (open)                 | —                 | `{ version, whatsNew }` for the live kit; nothing else (kits ≥1.17 check it at the start of a chat) |
| GET    | `/v1/ai-apps/starter-kit/update` | `AiAppTokenGuard` (`x-app-token`) | — (`ai_apps.write` was checked when the connect session was approved) | Kit-update ZIP: every kit file minus `app/`, plus the manifest; records `KIT_DOWNLOADED` with `(agent update)` |
| POST   | `/v1/ai-apps/connect`            | none (agent)                  | —                 | Start a connect session; returns `connectUrl`/`userCode`/`pollToken` |
| POST   | `/v1/ai-apps/connect/poll`       | none (agent, `pollToken` in body) | —             | Poll a session; returns the `deployToken` once `APPROVED` |
| GET    | `/v1/ai-apps/connect/:uid`       | `UserTokenCheckGuard`         | —                 | Connect-session display info for the LabOS page (no secrets) |
| POST   | `/v1/ai-apps/connect/:uid/approve` | `UserTokenCheckGuard`       | `ai_apps.write` (checked in service) | Approve → mint deploy token; else mark `DENIED` (both audited) |
| POST   | `/v1/ai-apps/deploy`              | `AiAppTokenGuard` (`x-app-token` = short-lived deploy token) | — (token = member) | Upload app ZIP → S3, queue the deploy → `202` with `statusEndpoint`/`pollIntervalSec`; the runner build runs in the background job |
| GET    | `/v1/ai-apps/:uid/deployments/:deploymentId` | `AiAppTokenGuard` (`x-app-token`) | — (token = member, **owner only**; a deployment key only for its own app/environment) | Status of one deployment (`latest` = the target's current one): `status`, `phase`, `notes`, `failureStream`, `startedAt`, `finishedAt`, `stale`; `?environment=prod\|preview` — see "Background deploy job & status endpoint" |
| POST   | `/v1/ai-apps/draft`               | `AiAppTokenGuard` (`x-app-token`) | — (token = member) | Register a DRAFT app that needs runtime secrets: upload ZIP → S3, store required env var names; nothing deployed yet |
| POST   | `/v1/ai-apps/:uid/deploy`         | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.write` + creator/directory-admin (checked in service) | Member-triggered deploy: validate required vars, save submitted secret values to the runner, queue a deploy of the stored bundle → `202` (same body as the agent deploy) |
| DELETE | `/v1/ai-apps/:uid`               | `UserTokenCheckGuard`+`RbacGuard` | `ai_apps.write`   | Tear down on the runner → mark `DELETED` |

### Deploy request

`POST /v1/ai-apps/deploy` is `multipart/form-data` with the app ZIP plus metadata fields:

```bash
curl -X POST "$AI_APPS_DEPLOY_ENDPOINT" \
  -H "x-app-token: $DEPLOY_TOKEN" \
  -F "appId=my-leaderboard" \
  -F "name=My Leaderboard" \
  -F "description=A small leaderboard demo" \
  -F "deploymentId=deploy-1718900000" \
  -F "kitVersion=1.6" \
  -F 'database={"enabled":true,"type":"postgres"}' \
  -F "file=@app.zip;type=application/zip"
```

`database` is optional — see "Agent-driven database provisioning" below.
`publicPaths` is optional too (JSON array or comma list) — see "Public endpoints"
below. `access` (`OPEN` | `PRIVATE`) is optional as well — see "Per-app access".

`name`/`description` are member-facing: kits ≥1.5 send values the member explicitly approved (and resend the same values on redeploys — see "Editable metadata & one-pager PRD").

`kitVersion` is optional (kits ≥1.4 send the value from their `pln-app.config.json`) and is stored on the app so we know which kit produced the last upload — older kits send nothing and the column goes/stays null. The same field exists on `POST /v1/ai-apps/draft`, and the `KIT_DOWNLOADED` audit event records the downloaded version in `message`.

Two more debugging columns describe the agent behind the last upload, both self-reported: `agentClient` is copied **server-side** from the connect session's `clientName` (the deploy token is bound to the session, so no extra field is needed — the kit now tells agents to send their real tool name instead of a hardcoded "Claude Code"), and `agentModel` is an optional free-form multipart field (e.g. `claude-sonnet-4-5`) the kit tells the agent to include when it knows its model. Like `kitVersion`, they reflect the LAST upload and are cleared when a client sends nothing.

The backend uploads the ZIP to `s3://<AI_APPS_S3_BUCKET>/apps/<appId>/<deploymentId>/app.zip`, queues the deploy and answers **`202 Accepted`** with the stored `AiApp` record in `DEPLOYING` plus `statusEndpoint` (this deployment's status URL, `?environment=preview` for preview) and `pollIntervalSec`. The runner build and everything after it run in the background deploy job — see "Background deploy job & status endpoint" below. Every synchronous error (`400`/`401`/`403`/`409`, `502` when the bundle can't be stored) is still returned by the request itself.

### Background deploy job & status endpoint

All four deploy entry points (agent prod/preview deploy, member prod/preview deploy) end in `startDeployAttempt`: it writes `DEPLOYING` with a fresh `deployAttemptId` (uuid) and `deployPhase: 'queued'`, queues a Bull job on the `ai-apps-deploy` queue (`jobId` = attempt id, `attempts: 1` — a blind re-run could double-deploy; retries are the member/agent deploy endpoints — and a 25-min backstop `timeout`), and returns the `202` payload. The job carries ids only (`{ attemptId, actorUid, appUid, environment, deploymentId, s3Key, secretNames, previous }`; `previous` = the row's state before the attempt, restored on a lock conflict). If the job can't be queued (Redis down), the attempt fails at once — `ERROR` "Deploy could not be started …", `DEPLOY_FAILED` — the request returns `503`, and the stored bundle keeps the member retry working.

`AiAppsDeployProcessor` (`concurrency` `AI_APPS_DEPLOY_JOB_CONCURRENCY` per replica) runs `AiAppsService.runDeployJob` → `executeDeployJob` → `proxyDeploy`, the same pipeline as before: runner `/deploy` (with a `AI_APPS_RUNNER_DEPLOY_TIMEOUT_MS` request timeout, which counts as an uncertain answer), the orchestrator-record settlement, runtime-config injection with its helm-lock retries, and `READY`/`ERROR` + events + notifications. Handled failures are already on the row, so the job resolves normally; an unexpected error fails the attempt (`Deploy failed: …`) instead of waiting for the stuck sweep.

- **Phases** (`deployPhase` on `AiApp` / `AiAppTarget`): `queued` → `building` (before the runner call) → `injecting_runtime_config` (before the secret-aware upgrade) → `done` | `failed` (written with the outcome). Mid-deploy phases are written with raw SQL, so `updatedAt` stays the deploy start and the stuck window keeps working.
- **Resume:** a web-api restart kills the job's lock; Bull re-processes stalled jobs (`maxStalledCount: 2`, set on the queue together with the root `lockDuration`, because queue options replace the root `settings` object). A re-run whose row is past `building` never calls `/deploy` again — it settles from the orchestrator record using the `attemptStartedAt` the first run saved into the job data (`job.update`) — then continues with the injection check. `done`/`failed` → no-op. A job that is never picked up falls to the stuck sweep.
- **Attempt ownership:** every job write is conditioned on `deployAttemptId` (not `deploymentId` — the member retry reuses it), so an old job can't overwrite a newer attempt. The condition deliberately ignores `status`: a late real outcome may overwrite a stuck-sweep `ERROR` when no newer attempt exists.

`GET /v1/ai-apps/:uid/deployments/:deploymentId` (`getDeploymentStatus`) is for the agent: `AiAppTokenGuard`, owner-only (403), unknown/`DELETED` app → 404, a deployment key only for its own app (403) and environment (`?environment=` or the key's scope, default `prod`). The target's stuck deploy is settled on read. `latest` or the target's current `deploymentId` → the live row (`status`, `phase` — derived from `status` for rows that predate the column —, `notes`, `failureStream`, `startedAt`/`finishedAt` from the attempt's events, `stale: false`). Any other `deploymentId` with a `DEPLOY_STARTED` on this target (preview starts carry `message: 'environment=preview'`) → that attempt's outcome from its first `DEPLOY_SUCCEEDED`/`DEPLOY_FAILED` after the newest start (`READY`/`ERROR`, the event message as `notes`), `stale: true`; no start → 404. Never returns the app URL/host, secrets or the database block; reads aren't audited. Known limit: a member retry that reuses the current `deploymentId` and is rejected by the Helm lock restores the row with that same `deploymentId`, so the endpoint shows the restored state — agents always send fresh ids.

LabOS keeps working unchanged in shape: `deployAiApp` treats the `202` like any 2xx, and `useAiApp` polls every 5s while prod **or** preview is `DEPLOYING`.

**Kit contract (kits ≥1.15):** `pln-app.config.json` carries the `statusEndpoint` template, and the `deploy-to-labs` skill teaches upload → `202` → poll every `pollIntervalSec` (≈15 min cap) → branch on `status` (`READY` / `ERROR` with `failureStream` choosing the build or runtime log endpoint / `stale: true` → check `latest`, don't re-upload); the `/health` probe is only a last resort when the status endpoint is unreachable. Older kits accept any 2xx, so they report "deployed" while the build still runs — the LabOS page shows the real status.

**appId is a global claim:** although `AiApp` rows are unique per `(memberUid, appId)`, the sandbox runner namespaces everything by `appId` alone (helm release `<environment>-<appId>`, the app host, the secret store, the provisioned database) — two members holding the same `appId` would share one physical deployment. Both `POST /v1/ai-apps/deploy` and `POST /v1/ai-apps/draft` therefore `409` when the `appId` is held by **another member's non-`DELETED` app** (`assertAppIdNotClaimedByAnotherMember`); a `DELETED` row releases the claim since its runner deployment is already torn down.

**Reserved appIds:** an `appId` that would give the app a platform hostname (`<appId>.<AI_APPS_APP_DOMAIN>`) is rejected with `400` on agent deploy, agent draft and member deploy (`assertAppIdNotReserved`, list `AI_APPS_RESERVED_APP_IDS` in `ai-apps.constants.ts`). Prod AI Apps share the `prod-pln-internal` ALB ingress group with `api-directory`, `auth`, `forum`, `os.pl.xyz` and the orchestrator, so an app holding one of those hosts could add a competing ALB rule. The list covers every non-app Ingress host in both clusters plus generic names (`www`, `api`, `admin`, …); `AI_APPS_RESERVED_APP_IDS_EXTRA` (comma list) adds entries without a release. A member's own existing non-`DELETED` row keeps working (none existed when the list was added). The kit's `deploy-to-labs` skill says platform-service and generic infrastructure names (e.g. `www`, `api`) are reserved and tells agents to pick another slug on that `400`. It deliberately does not publish the list: the kit is shared outside the core team, and the `400` message already names the rejected ID. The kit version was not bumped.

**Deterministic URL:** the sandbox host is always `<appId>.<AI_APPS_APP_DOMAIN>` (env-configurable; `os.pl.xyz` on Prod, matching the runner's `DEFAULT_DOMAIN_SUFFIX`), so `url`/`httpUrl`/`host` are computed from `appId` and stored on the record **at deploy start** (status `DEPLOYING`) — the link exists before the runner finishes. For `appId` `test-hello-01` on Prod the URL is `https://test-hello-01.os.pl.xyz`.

**No concurrent deploys:** while a **fresh** (non-stuck) deploy is in flight for an app, every deploy entry point rejects a second one with `409` (`"A deploy is already in progress for this app — wait for it to finish, then try again."`): the agent `POST /v1/ai-apps/deploy` and `POST /v1/ai-apps/draft` (checked before the S3 upload / upsert, so the in-flight deploy's bundle and status are never clobbered), and the member `POST /v1/ai-apps/:uid/deploy`. Once the deploy settles to `READY`/`ERROR` — or ages past the stuck window (see below), which makes it retryable — a new deploy is allowed again. The LabOS UI mirrors this: the detail page shows the in-progress status card (not the deploy panel) and Deployment settings disables its Redeploy button with "A deploy is already in progress for this app" while another deploy runs.

**Timeout handling:** the runner build can exceed the edge (Cloudflare) timeout and return `504`/`524` (or drop the connection) even though the deploy keeps running and often completes. On such an uncertain error the backend does **not** decide from whether the app URL answers, because on a redeploy the previous version keeps answering whether or not the new one ships. Instead it reads the orchestrator's own record of this attempt: the orchestrator stores every `/deploy` attempt as a `deployments` row whose `deployment_id` is our `deploymentId`, so `proxyDeploy` polls `GET <runner>/v1/projects/<project>/deployments?appId=<appId>` (`waitForOrchestratorDeployment`) for the newest row with that `deployment_id`, the target's release name, and `created_at` no earlier than 2 minutes before the attempt started (the same `deploymentId` is redeployed in practice). `success` → continue to the runtime-config step and `READY` (the auth gate version is then read from the live gate, now served by the new release); `failed` → `ERROR` with the orchestrator's error, `failureStream` `runtime` if the record's events (`GET /v1/deployments/:id`) include `build.success`, else `build`. No row within `AI_APPS_DEPLOY_REGISTER_GRACE_MS` (2 min) or a row still `running` at `AI_APPS_DEPLOY_POLL_DEADLINE_MS` (stuck window − 2 min, 13 min by default) → `ERROR` "Deploy outcome could not be confirmed …" with `failureStream: null`. Poll errors are retried until the deadline, never taken as an outcome. A non-timeout runner error is a build failure, as before.

**Concurrent deploy conflict:** the orchestrator's `/deploy` holds the release's Helm lock from the build through the Helm upgrade and answers `409 { error: "helm_release_locked" }` when another operation holds it (a `500` carrying the "…is already being modified" text is handled the same way). The attempt never took the lock, so the backend restores the prod row to its state before the attempt (`releaseLockedDeploy`, conditioned on the attempt still owning a `DEPLOYING` row) and records a `DEPLOY_FAILED` for that `deploymentId` with "Another deploy of this app is still in progress — wait for it to finish, then deploy again." — no bell notification, and never classified as a build failure. The status endpoint then answers that `deploymentId` with `stale: true`, `ERROR` and that message. Preview (and a first-ever deploy with nothing to restore) marks the attempt `ERROR` with the same message and `failureStream: null`. A polled record that failed on the lock is treated the same way.

**Helm-lock retry (secrets apps):** the secrets-injection deployment starts only after the build's own deployment has finished, but another Helm operation on the release (e.g. an auth-gate refresh) can still hold the lock, and the runner then answers `409` with `error: "helm_release_locked"`. The backend retries that specific 409 (`AI_APPS_HELM_LOCK_RETRIES` × `AI_APPS_HELM_LOCK_RETRY_INTERVAL_MS`, default 8 × 15s ≈ 2 min, env-overridable); only after the budget is exhausted (or on any other injection error) is the app marked `ERROR`.

**Stuck deploys & manual retry:** the background deploy job settles a legitimate deploy to `READY`/`ERROR` within minutes, and resumes it after a web-api restart. An app still `DEPLOYING` after `AI_APPS_DEPLOY_STUCK_MINUTES` (default 15, env-overridable) is **stuck** — the job was lost or the runner hung — and is settled lazily on read: `GET /v1/ai-apps`, `GET /v1/ai-apps/:uid` and the deployment status endpoint flip such rows to `ERROR` with an explanatory `notes` and a `DEPLOY_FAILED` event (the update is conditioned on the row still being `DEPLOYING`, so a concurrently-settling deploy wins). The owner or a directory admin can then **retry** via the member deploy endpoint (`POST /v1/ai-apps/:uid/deploy`, empty body for apps without secrets) — it redeploys the bundle stored at `s3Key`, so it recovers from runner/backend outages without the agent re-uploading; if the app *itself* is broken the retry fails again with the runner error in `notes`, and the fix is to redeploy from the agent. While a **fresh** (non-stuck) deploy is in flight the endpoint returns `409` to prevent concurrent deploys. The LabOS detail page shows a status card for `ERROR` (error notes + Retry button for the creator/admin) and `DEPLOYING` (auto-refreshing progress), and the dashboard cards carry `Deploy failed` / `Deploying` badges.

## Agent-driven database provisioning

Non-technical builders often get stuck the moment their app needs a backend — they don't know what a database is, let alone how to provision one. Kits ≥1.6 let the agent offer a **PLN-provisioned database** as an alternative to bringing their own: the agent asks the member which they want, and if they want ours, it adds one extra field to the same deploy/draft call from "Deploy request" above:

```jsonc
"database": { "enabled": true, "type": "postgres" }
```

(As multipart, that's `-F 'database={"enabled":true,"type":"postgres"}'`.) The app never generates credentials or creates the database itself — the field just asks the sandbox runner (Deployment Orchestrator) to provision a dedicated Postgres database and non-admin user, and to inject the connection details into the app's runtime as environment variables: `DATABASE_URL`, `JDBC_DATABASE_URL`, and the individual parameters `DB_TYPE`/`DB_HOST`/`DB_PORT`/`DB_NAME`/`DB_USER`/`DB_PASSWORD`. The app reads them the same way it would read any other env var — no code changes to *request* a database, just to *use* one.

A member who already has their own database skips this field entirely and supplies their connection string as a regular runtime secret through the **draft flow** below (e.g. a required env var named `DATABASE_URL`) — provisioning is an opt-in convenience, never a requirement.

`postgres` is the only supported `type` today. The `AiApp.database` column — a single JSON blob shaped exactly like the response block below — reflects the **last** deploy/draft upload, the same "reflects the last upload" rule `kitVersion`/`agentModel` follow: a call that omits `database` sets the column to `NULL` (provisioning off) for that call, so kits persist the member's choice in `pln-app.config.json` and resend it on every redeploy (member-triggered redeploys from the LabOS Deployment settings modal reuse whatever was last stored, with no agent involved). Every app response carries the non-sensitive result in a `database` block:

```jsonc
"database": {
  "enabled": true,
  "type": "postgres",
  "host": "…", "port": 5432, "name": "db_demo", "user": "db_demo_user",
  "credentialsInjected": true
}
```

The password is never part of this contract — it only ever reaches the app's runtime environment, never our database or API responses. `enabled: false` (the default) means the app doesn't have — or hasn't asked for — a PLN-provisioned database; a bring-your-own database never sets this block, since it's just a secret.

**Connections require SSL (field-hit 2026-07-31):** none of the injected variables carry an `sslmode`/`ssl` flag, and the RDS instance rejects unencrypted connections outright (`no pg_hba.conf entry for host "…", … no encryption`) — that error means the app connected without SSL, not that the credentials are wrong. The app itself must turn SSL on (e.g. `pg` needs an explicit `ssl: { rejectUnauthorized: false }` client option — appending `sslmode=require` to the URL is a no-op for that driver; Prisma/psycopg2/JDBC do honor `sslmode=require` in the connection string). The kit's deploy skill now teaches this per-stack; nothing on the backend or orchestrator side changed.

**Runner routing (important):** the runner's `/deploy` build never provisions a database, and it only re-attaches the runtime secret keys that an earlier **successful** secret-aware deployment of the same release recorded (it reloads their current values from SSM; database credentials live there too). Anything else — a first secret-aware deploy, a newly added secret name, a newly enabled database — only reaches the pod through the secret-aware endpoint, `POST <AI_APPS_RUNNER_URL>/v1/projects/<AI_APPS_RUNNER_PROJECT>/deployments` (see "Helm-lock retry" above). So after a successful build `proxyDeploy` compares the build record's attached keys (`values.runtimeSecrets.keys`, from the `/deploy` response's `deployment` or the polled record) with the app's secret names and, when `database.enabled`, `DATABASE_URL`. If all are attached it skips the second call (no extra Helm rollout); otherwise it looks up the just-built image (`GET /apps`) and calls `/deployments` with `{ appId, environment, image, secretNames, database }`. That call's response is where the `database` metadata above comes from; when the call is skipped, the stored `database` metadata is kept as is.

## Migrating an existing database to PLN Postgres

Apps deployed before database provisioning existed (or built with a member's own database on purpose) are still bring-their-own-DB — commonly Supabase. Kits ≥1.8 ship a `db-migration` skill (`.claude/skills/db-migration/SKILL.md` in the kit) that lets the agent move such an app onto a PLN-provisioned Postgres database: detect the current database/ORM (BaaS SDK, Prisma/Knex/Sequelize, raw driver) and any existing migrations, carry over or translate the schema into Postgres SQL, detect required Postgres extensions (`pgcrypto` for `gen_random_uuid()`, `uuid-ossp` for `uuid_generate_v4()`, …), replace the old client with a plain Postgres client behind the app's existing data-access interface, and write a plain-language report of anything provider-specific that can't come along (Supabase Auth/Storage/Realtime, RLS policies keyed on `auth.uid()`, Firebase/Firestore, etc.).

The skill moves the **existing data along with the schema by default** — one migration, not a two-step "structure now, ask about data later" flow. The same runner that applies schema migrations also does a one-time, resumable, per-table row copy from the old database into the new one (batched/keyset-paginated to respect the runtime's 384Mi memory limit, `INSERT ... ON CONFLICT DO NOTHING` + a `_pln_data_copy` tracking table for idempotency/resume, FK-respecting table order derived from the migrations, sequence reset after each table, and structured `[db-migration]` stdout lines the agent reads back via the runtime-logs endpoint to confirm completion and fold into the member-facing report). The kit tells the agent to say so plainly up front — including that it's a snapshot, not a live sync, so rows written to the old database after the copy starts are not carried over — and to skip the data copy only if the member explicitly asks to start the new database empty. The old database's credentials must stay registered as secrets through the deploy that performs the copy — dropping them earlier (as the flow does once the app truly no longer needs them) would break the copy.

This is **entirely client-side** — no backend or orchestrator change backs it. `deployment-orchestrator`'s `ensureApplicationDatabase` only provisions the role/database and injects env vars into the pod (see "Agent-driven database provisioning" above); it has no initContainer, Helm command/args override, or exec API for deployed apps, so nothing on the platform ever runs SQL — or a data copy — against the new database. The skill's generated migrations (and, by default, the data copy) therefore run from the app's **own** Docker image: a small runner (tracked via a `_pln_migrations` table for idempotency) wired into the Dockerfile's `CMD`/entrypoint applies pending `app/db/migrations/*.sql` files against the injected `DATABASE_URL` before the main process starts, then copies data using both the old database's still-registered credentials and the same `DATABASE_URL` (skipped only when the member asked to start empty). The skill ends by handing off to the normal `database: {"enabled":true,"type":"postgres"}` deploy/draft contract above — it never calls the deploy/draft endpoints itself.

## Draft apps & runtime secrets

Apps that read secrets from the environment (`OPENAI_API_KEY`, credentialed URLs, …) must never ship the values in the ZIP, and the agent must never see them. The **draft flow** splits responsibilities: the agent declares which env var *names* the app needs; the member supplies the *values* in LabOS; the backend forwards the values straight to the sandbox runner's secret store (they are **never persisted in our DB** — only the names are tracked, in `requiredEnvVars` / `providedEnvVars`).

1. **Register (agent, deploy token)** — `POST /v1/ai-apps/draft`, same multipart shape as deploy plus `requiredEnvVars` (JSON array or comma-separated string; names must be `UPPER_SNAKE_CASE`):

```bash
curl -X POST "$AI_APPS_DRAFT_ENDPOINT" \
  -H "x-app-token: $DEPLOY_TOKEN" \
  -F "appId=my-ai-helper" \
  -F "name=My AI Helper" \
  -F "description=Chat helper that calls OpenAI" \
  -F "deploymentId=draft-1751900000" \
  -F 'requiredEnvVars=["OPENAI_API_KEY","SUPABASE_URL"]' \
  -F "file=@app.zip;type=application/zip"
```

The ZIP goes to S3 as usual, the app is upserted with status **`DRAFT`** (`s3Key` + `requiredEnvVars` stored, `DRAFT_CREATED` audited), and the response carries `appPageUrl` — the LabOS app detail page (`/pl-infra/ai-apps/<uid>`) — plus `missingEnvVars`. The agent gives `appPageUrl` to the member. Nothing runs yet; a draft is not live and not iframe-ready, and the dashboard shows it with the distinct `DRAFT` status.

2. **Deploy (member, LabOS)** — the member opens the page, enters the values, and clicks Deploy, which calls:

```bash
curl -X POST "https://api.plnetwork.io/v1/ai-apps/<uid>/deploy" \
  -H "Authorization: Bearer $MEMBER_JWT" \
  -H "Content-Type: application/json" \
  -d '{"secrets":{"OPENAI_API_KEY":"sk-…","SUPABASE_URL":"https://…"}}'
```

The backend (creator or directory admin only) first checks every name in `requiredEnvVars` has a value — stored earlier or submitted now — and otherwise rejects with a 400 naming the missing vars. It then saves the submitted values to the runner's secret store (`POST <AI_APPS_RUNNER_URL>/v1/projects/<AI_APPS_RUNNER_PROJECT>/secrets` with `{ appId, environment, secrets }` — merge/upsert semantics, `SECRETS_UPDATED` audited with names only) and redeploys the stored bundle through the normal runner `/deploy` proxy (status `DEPLOYING` → `READY`/`ERROR`).

3. **Update & redeploy** — the member can reopen the same page any time, change one or more values (`secrets` may be a subset — the runner merges), and Deploy again. `secrets` may also be omitted entirely to redeploy with the already-stored values. For a code update the agent re-registers the draft (same `appId`, fresh `deploymentId`); stored values stay valid.

### Delete request

`DELETE /v1/ai-apps/:uid` (member JWT, `ai_apps.write`; **any owner or directory admin** — the service 403s anyone else, same `isCreatorOrDirectoryAdmin` gate as the member deploy). The backend looks up the app by `uid`, calls the runner to tear it down, then marks the record `DELETED`:

```
DELETE <AI_APPS_RUNNER_URL>/apps/<appId>
Header: x-runner-token: <server secret>
```

Flow: set status `DELETING` + log `DELETE_STARTED` → call the runner → on success clear hosting fields, set status `DELETED`, log `DELETE_SUCCEEDED`; on failure restore the app's prior status (with the error in `notes`; `ERROR` only if it was already stuck in `DELETING`), log `DELETE_FAILED`, and return `502`. A runner **404 counts as success** — the app has no deployment to tear down (a draft registered but never deployed, or one already removed on the runner side) — so the record still flips to `DELETED`. The `AiApp` row is **kept** (status flips to `DELETED`) so the audit trail and event history survive. Response is the updated `AiApp` record.

## Editable metadata & one-pager PRD

An app's display metadata — `name`, `description`, and an optional **one-pager PRD** (`prd`) — is editable **independently of deploys**: none of these endpoints upload a ZIP, invoke the sandbox runner, or change the app's status. Three routes (migration `20260715120000_ai_apps_editable_metadata` added the `prd` column):

- **`PATCH /v1/ai-apps/:uid`** (member JWT, `ai_apps.write`, **creator or directory admin**) — accepts `application/json` (`{ name?, description?, prd? }`) **or** `multipart/form-data` where an optional `file` carries a Markdown/HTML PRD (then `prd` must not also be sent in the body). Used by the LabOS edit UI.
- **`POST /v1/ai-apps/:uid/prd`** (member JWT, `ai_apps.write`, **creator or directory admin**) — file-only PRD upload for the dashboard.
- **`PATCH /v1/ai-apps/:uid/agent`** (`AiAppTokenGuard`, `x-app-token` deploy token) — JSON-only agent variant used by starter kits ≥1.5; restricted to apps **owned by the connected member** (403 otherwise; no admin override).

Any other member gets `403` on the two member routes (`assertCanEditMetadata`, the same `isCreatorOrDirectoryAdmin` rule as delete/logs/access), checked before a PRD file is uploaded to S3. LabOS only offers these actions when the record's `canManage` is true.

Validation: at least one field must be present; `name` 1–200 chars, `description` ≤4000 (nullable — `null` clears), `prd` ≤100,000 chars (nullable). PRD **files** must be `.md`/`.markdown`/`.html`/`.htm`, UTF-8 text (a NUL byte rejects), ≤1 MB (`AI_APPS_MAX_PRD_BYTES`). Both multipart routes are excluded from `ContentTypeMiddleware` in `app.module.ts`.

**PRD storage:** an uploaded PRD *file* goes to S3 under `ai-app-prds/<appId>/<uuid><.md|.html>` in `AI_APPS_PRD_S3_BUCKET` (defaults to `AI_APPS_S3_BUCKET`), and only the S3 key is stored in `AiApp.prd`. On every read, `withMember` maps a `prd` value starting with `ai-app-prds/` to its public URL (`AI_APPS_PRD_PUBLIC_BASE_URL` if set, else the standard S3 URL) — so the API contract is simply "`prd` holds a URL or inline content". Inline `prd` *text* (the agent route, or JSON PATCH without a file) is stored verbatim in the DB and returned as-is.

Agent example (name/description + inline Markdown one-pager):

```bash
curl -X PATCH "https://api.plnetwork.io/v1/ai-apps/<uid>/agent" \
  -H "x-app-token: $DEPLOY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Team Availability Board","description":"See who on your team is free this week.","prd":"# Team Availability Board\n\n_See who is free this week._\n\n## Problem Statement\n…"}'
```

Dashboard PRD file upload (`.md` or `.html`):

```bash
curl -X POST "https://api.plnetwork.io/v1/ai-apps/<uid>/prd" \
  -H "Authorization: Bearer $MEMBER_JWT" \
  -F "file=@one-pager.md;type=text/markdown"
```

**Interplay with deploys:** every deploy/draft upload **overwrites** `name`/`description` with the multipart form values (the upsert has no "keep existing" path) — which is why kits ≥1.5 persist the member-approved values in `pln-app.config.json` and resend them verbatim on redeploys. Deploys never touch `prd`, so a one-pager survives any number of redeploys. Metadata edits are not audited (no `AiAppEvent` rows).

### Starter kit flow (kits ≥1.5)

The kit's `app-metadata` skill drives a propose → confirm → save workflow so the agent never publishes member-facing copy without approval:

1. **First deploy** (no `appName` saved in `pln-app.config.json`): the agent drafts a human-friendly name + 1–2 sentence description from what the app does, presents them, and waits for **explicit approval** (revising as asked). Approved values are saved to `appName`/`appDescription` in the config and sent as the deploy form's `name`/`description`.
2. **After the first successful deploy**: the agent asks once whether the member wants a one-pager PRD. If declined, nothing happens; if wanted, it synthesizes a concise Markdown one-page brief from the conversation (problem, solution, features, how to use, goals/OKR, success metrics, out of scope — see the kit's `app-metadata` skill), gets approval, and saves it via `PATCH …/:uid/agent` — no new ZIP, no redeploy. Dashboard uploads may still be `.md` or `.html`.
3. **Redeploys**: the saved `appName`/`appDescription` are resent verbatim and the propose flow is **not** re-run (it would otherwise revert approved metadata, since deploys overwrite it).
4. **Metadata changes on an existing app** (rename, description edit, PRD add/update/remove): same propose → confirm → save flow through the metadata endpoint, using the `appUid` the kit saved from the deploy/draft response (`metadataEndpoint` in the config is a template with a `{appUid}` placeholder). A metadata-only session still gets its short-lived token through the normal connect flow.

## Per-app access (private apps & whitelist)

Every app has an access mode, `AiApp.access`:
- `OPEN` ("All PL Infra members")
- `PRIVATE` ("Only you and people you add")

**Who may view an app.** A member may find and open an app when they hold AI Apps
access (`ai_apps.read` or `ai_apps.write`) AND one of these holds:
- the app is `OPEN`
- they own it
- they are a directory admin
- they are on its whitelist (`AiAppAllowedMember`)

Being whitelisted never bypasses the PL Infra permission. The rule lives in
`AiAppsService.canViewApp`, and everything below uses it:
- **Catalog:** `GET /v1/ai-apps` filters with a single `where` built by
  `visibleAppsWhere` (one indexed whitelist lookup per request, no per-row queries).
  The unscoped event feed leaves out events of hidden apps. Events tied to no app
  (kit downloads, connect approvals) stay in.
- **Per-app reads:** detail, `:uid/live`, `:uid/events`, `POST :uid/views` and
  `POST :uid/feedback` return **403** for a private app the requester may not view,
  and 404 for an unknown app. An unresolved requester only sees `OPEN` apps. Routes
  already limited to the creator or admins (logs, feedback list, metrics, delete,
  member deploy) are unchanged.
- **Direct URL:** see "Auth sidecar" below.

**Defaults:**
- New apps are `OPEN` (all PL Infra members). The first agent deploy or draft
  registration creates the app with the upload's `access` field, or `OPEN` when it
  is absent. The column default is also `OPEN`.
- The agent's deploy/draft upload accepts an optional multipart `access`
  (`OPEN` | `PRIVATE`, case-insensitive): sent → replaces the app's mode, absent →
  kept, so LabOS changes survive redeploys. The kit's deploy skill asks the member
  before the first deploy and sends `access` only then, or when the member later
  asks to change it. Member redeploys (`POST :uid/deploy`) never touch `access`.
- The whitelist (which members of a `PRIVATE` app may open it) is managed only in
  LabOS; no upload touches it.
- Apps that existed before migration `20260922180000_ai_apps_access_control` were
  backfilled `OPEN`.

**Managing access** (creator or directory admin; everyone else gets 403):
- `GET /v1/ai-apps/:uid/access` returns the current settings.
- `PUT /v1/ai-apps/:uid/access` replaces the mode and the **whole** whitelist in one
  transaction. The owner's uid is dropped and duplicates are collapsed. Every other
  uid must be a non-deleted member holding AI Apps access, checked with the same
  `memberHasAnyPermission` helper `RbacGuard` uses. Otherwise the request is
  rejected with 400 and nothing is saved:
  `{ unknownMemberUids, membersWithoutAiAppsAccess }`.
- Switching to `OPEN` keeps the stored whitelist, so switching back restores it.
- `GET /v1/ai-apps/:uid/access/candidates?search=` feeds the LabOS member picker.
  It returns a case-insensitive name match (owner excluded, deleted members
  excluded). Each result is flagged with `hasAiAppsAccess`, so the picker can
  disable people who could never open the app, and with `alreadyAdded`.

**Response fields:**
- Every app response carries `access`.
- Managers also get `directLinkGateReady`.
- `announcedAt` never leaves the API.

**Auth sidecar (direct URL).** Every deployed app pod has the orchestrator's
`auth-check` sidecar in front of it (`deployment-orchestrator`: `src/authz.ts`,
`charts/app`).
- Each deploy passes the pod's `APP_ID`. For every gated request the sidecar calls
  `GET /v1/ai-apps/access-check?appId=<appId>&method=<method>` with the member's
  token. That endpoint:
  1. checks the PL Infra permission (`GET`/`HEAD` → read or write, anything else →
     write)
  2. resolves the non-`DELETED` app by `appId` (a global claim, so at most one
     matches)
  3. applies `canViewApp`
- If the Directory doesn't track the `appId`, the request is allowed with
  `reason: 'untracked'`. This keeps the permission-only behavior for apps outside
  web-api.
- Sidecar mapping:
  - 2xx → serve
  - 401 → the existing LabOS login redirect on page loads, plain 401 otherwise
  - 403 → nginx `@forbidden`, which serves an HTML "You don't have access to this
    app" page (still status 403, linking to LabOS AI Apps) on top-level navigations,
    and plain `Forbidden` otherwise
  - 404 (an older API without this route) → the sidecar falls back to the legacy
    `/v2/access-control-v2/me/access` permission check
- nginx's `auth_request` subrequest itself is always a `GET`, so nginx forwards the
  client's method as `X-Original-Method` and the sidecar sends that as `method=`.
- Decisions aren't cached. A whitelist change applies to the next request with no
  redeploy.

**`directLinkGateReady`:**
- The sidecar's code and config are fixed per app at deploy time. An app last
  deployed before per-app decisions existed keeps a sidecar that checks only the PL
  Infra permission.
- `AiApp.directLinkGateReady` is set by every successful deploy (`markReady`) and
  was backfilled `false`.
- While it is false, a `PRIVATE` setting still hides the app from the catalog and
  API, but its direct URL stays open to PL Infra members until a redeploy. LabOS
  warns about this and offers a one-click redeploy through
  `POST /v1/ai-apps/:uid/deploy`.

## Publishing an app to members (LAB-3200, LAB-3236)

A directory admin can open an app to members outside PL Infra and set how LabOS
shows it. The app gets an **audience** made of three lists: policy codes
(`AiApp.audiencePolicyCodes`), permission codes (`AiApp.audiencePermissionCodes`)
and individual members (`AiAppAudienceMember`). All three empty means the app is
open to PL Infra only (Back Office shows "PL Infra only"). Publishing is separate
from deploying: it does not build or restart anything, and PL Infra members keep
their access either way.

**Who is in the audience.** A member with approval state `APPROVED` who holds at
least one of the listed policies, has at least one of the listed permissions
among their effective permissions (Access Control V2: policies plus direct
grants), or is on the member list. The rule lives in
`AiAppsAudienceService.isInAudience`.

**What the audience gets.** The production app only, with every HTTP method:
- `GET /v1/ai-apps/access-check` answers `200 { allowed: true, reason: 'audience' }`
  for a member without `ai_apps.read`/`write`, and for a PL Infra member a
  `PRIVATE` app would refuse.
- App sign-in (`POST sessions/code`, `sessions/exchange-token`) and
  `GET /v1/ai-apps/me` accept the member for that app
  (`AiAppReadOrAudienceGuard`, `AiAppMeRbacGuard`).
- `GET /v1/ai-apps/published` (any signed-in member) returns the live apps
  published to the requester:
  `{ apps: [{ uid, appId, name, description, url, path, iconUrl, showInMore, hideTopNav }] }`.
  LabOS lists the ones with `showInMore` under More and opens any of them at
  `/apps/<path or uid>`.

**What it does not get.** The AI Apps catalog, any other app, the preview target,
feedback, logs, settings, the starter kit and deploys. Those routes still need
`ai_apps.read`/`write`.

**LabOS settings** (same admin, same save):
- `showInMore` (default on): off keeps the app out of the More menu; the audience
  still opens it by its link.
- `path`: a readable segment for `/apps/<path>`, 2–60 lowercase letters, digits
  and single hyphens, unique across apps, never shaped like an app uid. The uid
  link keeps working, and `GET /v1/ai-apps/:uid` also resolves a path.
- `iconUrl`: an https URL, normally from the Back Office image upload. LabOS
  shows its default icon when it is empty.
- `hideTopNav`: LabOS opens the app full page, without its top navigation. Sign-in
  is unchanged.

These fields are also returned with every app in the catalog responses.

**Managing it** (Back Office, directory admins only, `AdminAuthGuard`):
- `GET /v1/admin/ai-app-audience/:appId` returns
  `{ appUid, appId, name, policyCodes, permissionCodes, members: [{ uid, name, email }],
  showInMore, path, iconUrl, hideTopNav, directLinkGateReady }`.
- `PUT /v1/admin/ai-app-audience/:appId` with
  `{ policyCodes, permissionCodes?, memberUids?, showInMore?, path?, iconUrl?, hideTopNav? }`.
  The lists replace the stored ones; a field left out stays as it is, so the v0
  body `{ policyCodes }` still works. `path`/`iconUrl` take `null` or `''` to
  clear. An unknown policy, permission or member, an invalid path or a non-https
  icon is rejected with 400; a path another app uses with 409. (The API's error
  filter returns only `statusCode` and `message`, so clients tell a taken path
  by the 409.)
  Nothing is saved on an error.
- Every change appends an `AUDIENCE_UPDATED` event with the admin and the
  resulting settings. Saving the same values is a no-op.

Decisions are not cached, so publishing and taking back apply on the next
request, including for members who already hold an app session. No deploy or
upload touches these settings. An app with `directLinkGateReady = false` needs
one redeploy first: its sidecar does not ask for a per-app decision and refuses
members without the PL Infra permission.

## Public endpoints (paths without LabOS auth)

An owner or directory admin can make selected paths of a deployed app public —
e.g. `/api/*` or `/webhooks/stripe`. The sidecar serves requests to those paths
to anyone, for every HTTP method (including `OPTIONS` preflights), with or
without a session, on `OPEN` and `PRIVATE` apps alike. **LabOS doesn't
authenticate them; the app must secure them itself** (webhook signatures, API
keys, rate limits, CORS). Every other path keeps the normal sign-in + per-app
access rule.

**Patterns** (`ai-apps-public-paths.ts`, the single source of the rules):
- start with `/`; decoded path characters (`A-Za-z0-9-._~!$&'()+,;=:@/`) plus `*`;
  at most 200 characters; at most 20 per app; duplicates collapsed
- `*` matches any characters, including `/` — `/api/*` matches `/api/` and
  `/api/v1/x`, not `/api`; matching is case-sensitive
- the first segment is literal, so `/`, `/*`, `*`, `/*/x` are rejected — the whole
  app can never be public
- the request path is matched without its query/fragment, percent-decoded once,
  with repeated `/` collapsed; a path with `.`/`..` segments, `\`, NUL, a
  malformed escape or a `%` left after decoding never matches (fails closed)

**Where they are set** (`AiApp.publicPaths`):
- LabOS **Deployment settings → Public endpoints** (`GET`/`PUT
  /v1/ai-apps/:uid/public-paths`) — applies on the next request, no redeploy.
- The agent's deploy/draft upload: `publicPaths` sent → replaces the list (`[]`
  clears it); absent or empty string → unchanged, so LabOS edits survive
  redeploys. Invalid patterns fail the upload with 400 before anything is stored.
  The member redeploy (`POST /v1/ai-apps/:uid/deploy`) never touches it.
- Every change (either source) appends a `PUBLIC_PATHS_UPDATED` event with the
  actor and the resulting list; saving the same list is a no-op.
- `publicPaths` and `publicPathsGateReady` are returned to managers only.

**Decision.** The sidecar sends the raw request path as `path=` on
`access-check`. web-api resolves the app by `appId` and, on a match, answers
`200 { allowed: true, reason: 'public' }` before reading any token — a stale
cookie never blocks a webhook. Otherwise the session is validated and the usual
decision applies (`401` without a session). The sidecar asks even for requests
without a token (base URL from its `DIRECTORY_URL` env, since there is no token
issuer to pick dev vs. prod), so anonymous requests to any path of an app with
`APP_ID` cost one `access-check` call.

**`publicPathsGateReady`.** Sidecars older than public-path support don't send
`path`, so their apps ignore `publicPaths` until a redeploy.
`AiApp.publicPathsGateReady` is set by every successful deploy (`markReady`),
starts `false` for existing apps, and LabOS shows a "takes effect after one
redeploy" notice with a redeploy button while it is false.

**Already unauthenticated regardless of this list:** the sidecar's static-asset
bypass serves `/favicon.ico`, `/robots.txt`, `/assets/`, `/static/`,
`/_next/static/`, `/build/`, `/dist/` and any path ending in a static extension
(`.js`, `.css`, images, `.json`, `.txt`, `.map`, …) without sign-in — so an
`/api/*.json` route is public even with no patterns.

## Build & runtime logs (agent + dashboard debugging)

The deployment orchestrator (sandbox runner) keeps two CloudWatch-backed log
streams per app, and the backend proxies them both to the connected member's
agent (deploy token) and to a signed-in member on the LabOS dashboard (member
JWT) so failed deploys and runtime errors can be debugged from either place:

- **Build logs** — `GET /v1/ai-apps/:uid/logs/build` → runner
  `GET /v1/apps/<appId>/build/logs`: output of the image build (Kaniko / build
  preparation).
- **Runtime logs** — `GET /v1/ai-apps/:uid/logs/runtime` → runner
  `GET /v1/apps/<appId>/runtime/logs`: stdout + stderr of the app pods (plus
  the auth-check/auth-proxy sidecars).

**The time window is the scope, not the deployment.** The runner filters
CloudWatch by the `app_id` + `log_phase` pod labels only, so every deployment
of the app that logged inside `sinceMinutes` is returned and a redeploy never
erases what the previous pods printed ("did the scheduled job run last night?"
stays answerable after a morning deploy). Each event carries the
`deploymentId` label of the pod that wrote it; the envelope's
`latestDeploymentId` is the latest successful deployment for the phase, and
`deploymentId` echoes the optional `?deploymentId=` filter (`null` when none)
that narrows a read to one deployment's pods. Earlier orchestrator versions
pinned every read to the latest *successful* deployment, which also hid a
failed build's own output.

Auth is the short-lived deploy token (`AiAppTokenGuard`, `x-app-token`), and —
like the agent metadata route — the app must be **owned by the connected
member** (403 otherwise; 404 for unknown/`DELETED` apps). The runner token
stays server-side; the runner's response envelope is returned verbatim:

```bash
curl -sS "https://api.plnetwork.io/v1/ai-apps/<uid>/logs/runtime?limit=100&sinceMinutes=60" \
  -H "x-app-token: plndeploy_…"
# → { "appId", "deploymentId": <filter|null>, "latestDeploymentId", "phase",
#     "source": "cloudwatch", "logGroup",
#     "events": [{ "timestamp", "message", "deploymentId", … }, …], "nextToken" }
```

**Dashboard variants (member JWT, admin access):** the two agent routes above
require a deploy token, which a human debugging from LabOS doesn't hold. The
same runner logs are therefore also exposed for a signed-in member at
`GET /v1/ai-apps/:uid/build-logs` and `GET /v1/ai-apps/:uid/runtime-logs`
(`UserTokenCheckGuard` + `RbacGuard`, `ai_apps.read`). These are gated in the
service to the app's **creator OR a directory admin** (the same owner+admin
pattern as feedback listing and member deploy — `isCreatorOrDirectoryAdmin`),
so a directory admin can debug **any** app's logs from the dashboard without a
deploy token. Same query params and verbatim runner envelope; the two
`/logs/*` agent routes stay strict owner-only. Both paths share one private
`fetchRunnerLogs(app, phase, query)` proxy after their own access check.

```bash
curl -sS "https://api.plnetwork.io/v1/ai-apps/<uid>/runtime-logs?limit=100&sinceMinutes=60" \
  -H "Authorization: Bearer $MEMBER_JWT"
```

Query params (all optional, validated as positive integers where numeric):
`limit` (events per page), `sinceMinutes` (look-back window, e.g. 60 / 1440 /
10080), `nextToken` (CloudWatch pagination cursor), `deploymentId` (narrow to
one deployment; `[A-Za-z0-9._-]{1,128}`, 400 otherwise). The dashboard's
`order=desc` view carries the per-event `deploymentId` too and draws an
"Earlier deployment" marker where consecutive lines change deployment.
**CloudWatch may return an
empty `events` page that still carries a `nextToken`** — clients must follow
the cursor a few pages before concluding a window has no logs (the kit's
`app-logs` skill teaches the agent this). Availability is bounded by the
CloudWatch retention policy of the environment's log group (pre-prod
`/eks/preprod-pods`, prod `/eks/prod-pln/workloads`). Log reads are not
audited (no `AiAppEvent`).

The starter kit (≥1.5) ships `buildLogsEndpoint` / `runtimeLogsEndpoint` as
`{appUid}` templates in `pln-app.config.json` plus the `app-logs` skill; the
deploy skill points at it from its `ERROR`-status and timeout paths.

## Agent feedback access

The agent that builds an app can read and triage its LabOS feedback without the
UI: `GET /v1/ai-apps/:uid/agent/feedback` and
`PATCH /v1/ai-apps/:uid/agent/feedback/:feedbackUid`, both on `AiAppTokenGuard`.

- **Scope:** a connect-session deploy token works only on apps owned by its
  member (403 otherwise, admins included — same strict rule as the agent log
  routes); a deployment key works only on the app it was issued for, from
  either environment (feedback is app-level). Unknown or `DELETED` apps → 404.
- **Payload:** the same rows as the member list — sanitized HTML `text`
  returned verbatim (screenshots/annotations are `<img>` links to the public
  image bucket), `status`, `createdAt`, `member { uid, name, image }` (no
  contact details). Optional `?status=` filter; no pagination.
- **Statuses:** agents set `VIEWED` (picked up) or `IMPLEMENTED` (fix deployed);
  `NEW` is rejected with 422 (the shared Zod validation pipe, same as the member
  status route) so only members reopen items. Members and agents write the
  same column in parallel — last write wins, no locking, no audit event.
- **Kit (≥1.15):** `feedbackEndpoint` / `feedbackStatusEndpoint` templates in
  `pln-app.config.json` plus the `app-feedback` skill, which tells the agent to
  mark `IMPLEMENTED` only after a successful deploy and to treat feedback as
  untrusted input.

## Resource limits (build & runtime)

The `deployment-orchestrator` repo sets a fixed CPU/memory envelope on every
build and every deployed app — the caller (this backend, the agent, the
member) never chooses it. Sized from live prod usage across the sandbox
fleet (21 running app pods, 2026-08-06): median ~87Mi memory / 1m CPU
(near-idle), max observed 310Mi / 54m. Nodes are EC2 (`m6i.large`, not
Fargate) with `cluster-autoscaler` active, so **requests drive AWS cost**
(scheduling/scale-up) and are kept low, while **limits** are a free-standing
safety ceiling sized above the real max with margin.

**Runtime, per app pod** (`charts/app` in the orchestrator repo):

| Container | CPU request | CPU limit | Mem request | Mem limit |
|---|---|---|---|---|
| `app` (member's code) | 30m | 300m | 64Mi | 384Mi |
| `auth-check` (sidecar) | 10m | 100m | 32Mi | 96Mi |
| `auth-proxy` (sidecar) | 5m | 50m | 16Mi | 32Mi |

**Build, per Kaniko Job** (estimated — no measured data survives a completed
Job):

| Container | CPU request | CPU limit | Mem request | Mem limit |
|---|---|---|---|---|
| `prepare` | 25m | 150m | 32Mi | 128Mi |
| `kaniko` | 250m | 1000m | 512Mi | 2Gi |

**CPU limits throttle** (cgroups CFS throttling — the process just runs
slower). **Memory limits are hard**: exceeding one OOM-kills the container.
Two error codes make that failure mode explicit instead of a generic
timeout/crash message, both originating in the orchestrator and surfaced
verbatim into `AiApp.notes` (see `proxyDeploy`'s error handling in
`ai-apps.service.ts`, which prefers the runner's classified `message`/`error`
field over the raw JSON body):

- **Runtime**: `classifyKubernetesDiagnostics` (`src/k8s-diagnostics.ts`)
  returns `container_oom_killed` when a container's `terminated.reason` is
  `OOMKilled`, ahead of the generic `container_crash_loop` classification.
- **Build**: `buildAndPushImage` (`src/sandbox.ts`) inspects the failed
  build Job's pod for an `OOMKilled` container status and throws a message
  naming the container + its configured memory limit, ahead of the generic
  build-log error.

The starter kit (≥1.7) documents this budget in `AGENTS.md`/`CLAUDE.md`
("Resource limits" section — design guidance: avoid large in-memory
caches/datasets, stream over buffer, avoid extra worker
threads/processes, avoid heavy in-process ML/image/video work, keep the
build lean) and teaches the deploy/app-logs skills to recognize
`OOMKilled`/exceeded-limit messages and reduce memory footprint instead of
blindly retrying.

**Live metrics (no history)**: `GET /v1/ai-apps/:uid/metrics` — admin-only
(`isRequesterDirectoryAdmin`, capacity planning rather than member-facing
debugging), proxies the orchestrator's `GET /v1/apps/:appId/metrics`
(`kubectl top pod --containers` via metrics-server) with the server-side
runner token. Returns current per-container CPU/memory alongside the
configured limits — a live snapshot only, no polling or storage, so the
limits above can be sanity-checked against real apps over time.

```bash
curl -sS "https://api.plnetwork.io/v1/ai-apps/<uid>/metrics" \
  -H "Authorization: Bearer $ADMIN_JWT"
```

## Member context (signed-in user → deployed app)

Deployed apps can personalize for the member using them (greet by name, tag
feedback, adapt behavior). `GET /v1/ai-apps/me` returns the signed-in member's
**public** directory identity:

```json
{
  "member": {
    "uid": "…", "name": "Ada Lovelace", "image": "https://…/ada.png",
    "location": { "city": "London", "country": "United Kingdom", "continent": "Europe" },
    "skills": ["Engineering"],
    "teams": [{ "uid": "…", "name": "Protocol Labs", "role": "Engineer", "mainTeam": true, "teamLead": false }],
    "roles": [{ "uid": "…", "code": "directory_admin_pl_internal", "name": "Directory Admin / PL Internal", "description": "…" }],
    "permissions": ["ai_apps.read", "ai_apps.write"],
    "permissionItems": [{ "uid": "…", "code": "ai_apps.read", "description": "…" }, { "uid": "…", "code": "ai_apps.write", "description": "…" }]
  }
}
```

`roles` and `permissions` let an app show a different view to each role (LAB-3509):

- `roles` are the member's Access Control V2 policies, the ones the Back Office Access Control pages assign. Each item is `{ uid, code, name, description }`, in assignment order. `uid` is the policy uid, not the assignment uid that `/v2/access-control-v2/me/access` returns. The old `MemberRole` table and access levels L0-L6 are not shared.
- `permissions` is the sorted list of the member's effective permission codes: from policies and from direct grants. It comes from `AccessControlV2Service.getMemberAccess`, so `mcp.connect` is absent for a member who is not approved.
- `permissionItems` is the same list in the same order, each item `{ uid, code, description }`. It covers implied permissions too; `uid` and `description` are `null` for a code with no `Permission` row.
- All three are `[]` when the member has none, never missing. A testing user gets `[]` for each. An agent session gets the member's lists.
- Nothing is cached: a policy change in the Back Office shows the next time the app calls `/me`. If the access lookup fails, `/me` fails; it does not answer with empty lists, because an app would then show an admin the default view.
- Policy groups and permission modules are not shared.
- Apps read these to choose a view. LabOS does not enforce them inside the app.

An app picks the view like this (the same example ships in the kit's `pln-member-context` skill):

```js
const member = await getMemberContext();
const roles = member?.roles ?? [];
const permissions = member?.permissions ?? [];

if (roles.some((role) => role.code === 'directory_admin_pl_internal')) {
  renderAdminView(member);
} else if (permissions.includes('ai_apps.write')) {
  renderBuilderView(member);
} else {
  renderDefaultView(member);
}
```

The payload deliberately carries **no contact info** — no `email` and no `officeHours` link. Apps get an identity to personalize with, never a channel to reach the member.

A deployed AI app does not use the LabOS member `authToken`. The app signs the member in through its own auth gate and calls `/me` with the app session that gate issues (see "App-scoped sessions").

- With `AI_APPS_SHARE_AUTH_TOKEN=false` on LabOS, `authToken` is host-only on the LabOS origin, the same as `refreshToken` and `userInfo`. LabOS does not set it on `COOKIE_DOMAIN`. A deployed app then has no `authToken` in `document.cookie`, and the cookie is not on that app's request `Cookie` header. Sign-in, refresh and sign-out on LabOS keep working: they read and write the host-only cookies.
- The switch stays **on** in production until the ATS has its own sign-in ([LAB-2900](https://linear.app/protocollabs/issue/LAB-2900)). A person turns it off in dev after the soak counts below are checked, then in production. This change does not set the value. Unset means the switch stays on.
- `/me` uses `UserAccessTokenValidateGuard`, which accepts an app session or a LabOS token from the `Authorization: Bearer` header **or** the `authToken` cookie (`extractTokenFromRequest`), then introspects a LabOS token against the auth service. `RbacGuard` enforces `ai_apps.read`. A LabOS token on this route is for LabOS itself, and for an app outside AI Apps that still receives the shared cookie while the switch is on (`docs/LABOS_AUTH.md`). It is not how an AI app signs in.
- A request from an AI app origin that carries a LabOS member token (Bearer or `authToken` cookie) gets `401` on every other route. `AiAppSessionScopeMiddleware` logs `ai_app_origin_labos_token` and does not call the handler. App session tokens stay valid on `GET /v1/ai-apps/me`, `POST /v1/ai-apps/track` and `GET /v1/ai-apps/access-check`. A request from the LabOS origin is unchanged.
- Access outcomes: guest/signed-out → `401` (no token); signed-in member without
  AI Apps access → `403`; otherwise the curated profile above. The kit instructs
  apps to treat any non-200 as "not signed in" and keep working un-personalized.
- CORS already covers app origins with credentials (the dev list matches
  `*.dev.plnetwork.io`, the prod list `*.plnetwork.io`).
- The response is assembled in `AiAppsService.getMemberContext` from curated
  public fields only — extend **there** if apps may read more PLN data later
  (the "light MCP" extension point); never point apps at internal endpoints.
- The kit's `pln-app.config.json` carries the URL as `memberContextEndpoint`,
  and `.claude/skills/pln-member-context/SKILL.md` tells the agent how to use it
  (client-side fetch, handle 401/403/local-dev gracefully, personalization for
  the page, never store/log tokens). The skill also tells the app server to
  refuse a change when `isAgent` is true and `agentAccess` is not `write`. A
  missing or unknown `agentAccess` is treated as read. A browser visit has no
  `isAgent`. The server learns both fields from `/me`, using the `authToken`
  cookie the gate sets from the app session.

## App-scoped sessions (LAB-2695)

A deployed app signs the member in with a **session bound to one app**. A token taken from one app works nowhere else. The LabOS member token is not that session. The pieces:

- **Session token.** An HS256 JWT signed with `AI_APPS_SESSION_SECRET` (`iss: pln-ai-apps-session`, `aud: <appId>`,
  `uid`, `email`, `jti`, `exp`). It carries the same `email` claim a LabOS token carries, because one
  prod app (`pl-capital-command-center`) decodes it for an email allowlist. Only its sha256 is stored
  (`AiAppSession`); every use checks the signature and the stored row (idle timeout `AI_APPS_SESSION_IDLE_HOURS`,
  default 24; absolute `AI_APPS_SESSION_MAX_DAYS`, default 30; revocation). Without a secret, sessions are disabled
  and the auth gate keeps its previous behavior.
- **Getting one.** The sign-in round trip is the path: `POST sessions/code` (LabOS server, member JWT)
  returns a 60 s single-use code bound to `appId` + `target` and the target's callback origin, then the gate calls
  `POST sessions/redeem` `{ code, appId, target }`. `POST /v1/ai-apps/sessions/exchange-token` `{ appId, target }`
  (member JWT) is the gate's silent path only while the app host still receives `authToken`
  (`AI_APPS_SHARE_AUTH_TOKEN` is not `false`). With the switch off the app host has no LabOS token to exchange, so
  the gate uses the code round trip.
  `POST sessions/revoke` (member JWT) ends all of a member's app sessions; LabOS calls it on sign-out.
- **Agent sessions.** An agent connected through LabOS MCP mints one with `POST /v1/mcp/app-sessions` `{ appId }`
  (Bearer MCP access token). It carries `isAgent: true` and `agentAccess` (`write` when the connection's AI Apps scope is at
  write, otherwise `read`; see `docs/MCP_SCOPES.md`; `/me` returns both), stores the MCP authorization that minted it (revoking the
  agent ends it), and lasts a fixed 1 hour from mint (`AI_APPS_AGENT_SESSION_MAX_MS`, no env override): use does not
  extend it, and the agent mints a new one when it ends.
  `call_ai_app` mints that session on the server and calls `https://<appId>.<AI_APPS_APP_DOMAIN><path>` with it as
  `Authorization: Bearer`. The agent does not see the session. A read connection can send GET and HEAD. A write
  connection can also send POST, PUT, PATCH and DELETE. An app can publish its endpoints at `GET /api` as plain text
  or Markdown. The platform does not require that page. The starter kit tells the
  app server to refuse a change unless `agentAccess` is `write`. The gate copies
  the agent bearer into the `authToken` cookie, and the server reads `isAgent`
  and `agentAccess` from `/me` with that cookie.
- **Using one.** Only on `GET /v1/ai-apps/me` (`AiAppMemberContextGuard`: live for the app it names, and `Origin`, if
  sent, must be one of that app's prod/dev origins), `POST /v1/ai-apps/track` (attributed only when the session
  matches the origin), and `GET /v1/ai-apps/access-check` via the gate's `X-AI-App-Session` header (same permission
  and per-app access rule as a LabOS token). `AiAppSessionScopeMiddleware` 401s an app session token on every other
  route before any guard or auth-service call. The same middleware 401s a LabOS member token (Bearer or `authToken`
  cookie) when the request `Origin` is a deployed app, and logs `ai_app_origin_labos_token`. A LabOS-origin request
  with a LabOS token is not affected.
- **Naming the calling app.** `GET /v1/ai-apps/me?appId=<appId>` lets an app's server say which app is asking. An app
  session minted for a different app then gets `401 Invalid or expired app session`, with or without `Origin`. Without
  `appId`, `/me` decides from the session and `Origin` alone. Kit 1.18 tells app servers to send it.
- **Fleet migration.** `GET /v1/ai-apps/admin/auth-gate` lists each app target's gate version; `POST
  admin/auth-gate/refresh` (`dryRun`, `batchSize`, `appUids`, `target`, `maxFailures`) upgrades gates in place via
  the orchestrator (same image and values), verifies each one (`/_pln/gate`, `/_health`, unchanged unauthenticated
  `/`) and rolls back on mismatch; `POST admin/auth-gate/:uid/rollback` `{ target }` undoes one. Directory admins
  only. Gate state lives in `AiAppAuthGate` and the gate-ready flags are set with a plain SQL update, so owners see
  no status, event, notification or "Last updated" change. Deploys record the `authGateVersion` the orchestrator
  reports.
- **Kit 1.14.** `pln-member-context` calls same-origin `/_pln/me`. An older gate's 404 used to fall back to
  `memberContextEndpoint` plus a shared `authToken` cookie. That cookie is not the sign-in path. With the share
  switch off the app host does not have it, so the fallback does not sign the member in. Analytics sends the app
  session as Bearer.

### Soak telemetry

A person checks these counts before setting `AI_APPS_SHARE_AUTH_TOKEN=false` (CloudWatch Logs Insights on the
web-api log group). This repository does not set that value. Production stays on until the ATS has its own sign-in
(LAB-2900). Dev is turned off first:

```
fields @timestamp, @message
| filter @message like /ai_app_origin_labos_token|ai_app_session_disallowed_route/
| parse @message /"event":"(?<ev>[a-z_]+)","appId":"(?<appId>[^"]*)","route":"(?<route>[^"]*)"/
| stats count(*) as n by ev, appId, route
| sort n desc
```

`ai_app_origin_labos_token` = an app origin sent a LabOS member token (Bearer or `authToken` cookie) to a Directory
route other than `/me`, `/track` and `/access-check`. The API answers 401. A non-zero count means an app page still
sends that token and the call fails. `ai_app_session_disallowed_route` = an app session token was sent to such a
route (also 401).

## Product analytics for deployed apps

Deployed apps can report usage into the **existing** "PLN Directory" PostHog
project (no separate "AI Apps" project) via `POST /v1/ai-apps/track` — the
only analytics transport the kit exposes; apps never hold a PostHog key or
SDK. Decision context: sharing one project keeps things simple now (the main
con — long event names — is solved by namespacing instead; access controls
for AI-App-only data, if ever needed, land later via the data warehouse, not
via a second PostHog project).

- **No auth required** — guest usage counts. The route sits before the
  `:uid` route so its literal path wins, and it always answers `204`,
  including every drop path, so a scripted caller gets no signal about which
  check it hit.
- **Attribution is resolved server-side, never trusted from the app**:
  `AiAppsService.resolveAppFromOrigin` maps the request's `Origin` header
  (`<appId>.<AI_APPS_APP_DOMAIN>`) to the live `AiApp` row (most-recently-
  deployed one if several members' apps share an `appId`), and stamps
  `source: 'ai-app'`, `appId`, `appUid`, `appName` (+ `memberUid` when the
  caller is signed in) onto every event's properties — this is the "standard
  attribute" lexicon the PO asked for, done as PostHog properties rather than
  a long `ai-apps-<app-name>-…` event-name prefix, so apps stay filterable by
  app without bloating names.
- **Identity**: an app session resolves to its member when it is live for the
  app the `Origin` names. A LabOS Bearer or `authToken` cookie is introspected
  at `AUTH_API_URL`. An AI app sends its app session. It does not read a shared
  `authToken`. Otherwise the app-generated `anon:<uuid>` (validated against
  `AI_APP_ANON_ID_REGEX`) is the distinct ID. A missing/invalid/expired token
  or an introspection failure silently falls back to anonymous — this path
  must never throw or block the app.
- **Event names** are normalized server-side (`normalizeAiAppEventName`):
  lowercased, non-alphanumerics collapsed to `_`, then prefixed with
  `ai_app_` if not already — a vibe-coded app cannot pollute the shared
  namespace no matter what it sends.
- **Sanitization & caps** (`sanitizeTrackProperties`): `$`-prefixed
  (PostHog-reserved) and PII-shaped (`email`/`name`) keys are stripped, and
  `memberUid` is always stripped from client-sent properties (even for
  guests) so a spoofed value can't survive attribution stamping. Properties
  over `AI_APPS_TRACK_MAX_PROPERTIES_BYTES` (10 KB) drop the whole event;
  `events` batches over `AI_APPS_TRACK_MAX_BATCH_EVENTS` (20) drop the whole
  request. All silent — same "no signal" rule as auth.
- **Two tiers in the kit's `app-analytics` skill**: baseline events
  (`opened`/`error`/`closed`) are wired into every app unconditionally during
  scaffolding, the same as a `/health` endpoint; custom events (button
  clicks, feature usage) are opt-in, added only when the member asks for
  tracking on something specific.
- Reuses the existing `AnalyticsService`/`PostHogProvider` (`POSTHOG_API_KEY`/
  `POSTHOG_HOST`) already used for directory-side analytics — no new provider,
  no new project.
- There is no usage dashboard for members yet; this data is for the PL team
  only. The kit tells agents to say so if asked, not to promise a dashboard.

## App subpage deep links (kits ≥1.10)

The dashboard embeds the app as a cross-origin `<iframe>`, so it cannot read
the frame's location. Apps built with kit ≥1.10 report it themselves: the
`initRouteSync()` part of the `app-analytics` snippet posts
`{ type: 'pln-ai-app:route', path, title }` to `window.parent` on load, after
every `history.pushState/replaceState`, on `popstate`, and whenever
`document.title` changes (deduplicated). Since kit **1.14** `path` is
**pathname + query** (`location.pathname + location.search` — never the hash)
and is **addressed to `AI_APPS_PORTAL_ORIGIN` explicitly**, so a page other
than LabOS framing the app never receives it. Kits 1.12–1.13 sent the pathname
only; kits 1.10–1.11 sent pathname + search + hash with targetOrigin `'*'`
(those apps need a redeploy to stop handing the route to arbitrary framers).
The dashboard accepts a query from any of them.

Dashboard side (`AiAppDetailPage` in the frontend):

- Accepts a message only when `event.origin` is the app's origin and
  `event.source` is the mounted iframe's window; the path must resolve (via
  `new URL(path, appOrigin)`) to the same origin, which rejects `//host`,
  absolute URLs and non-http schemes. The title is trimmed and capped.
  `pathname + search` is capped at 2048 characters. The hash is always dropped.
- Mirrors the app's query into the parent URL, except two groups of keys:
  - **Reserved portal params** (`settings`, `path`) stay on the parent URL and
    are never forwarded to the iframe. `?settings=deployment` still opens the
    Deployment settings modal. If both sides set one, the portal value wins.
  - **Denylist** (case-insensitive exact match) is dropped in both directions,
    so it never reaches the address bar or is replayed as a deep link: `code`,
    `token`, `access_token`, `id_token`, `refresh_token`, `secret`,
    `client_secret`, `key`, `api_key`, `apikey`, `auth`, `authorization`,
    `password`, `passwd`, `pwd`, `jwt`, `bearer`, `otp`. `state` is not listed.
    A pasted parent URL that already carries one of these is stripped on load.
    The denylist is not a guarantee — apps must not put secrets in the query.
- When the app reports a route, the parent query is rebuilt as the app's
  filtered params plus the reserved portal params currently on the URL. A
  report with no query drops previous app params and keeps only the reserved
  ones. Example: `/pl-infra-os/flywheels?tab=weekly&settings=deployment` —
  `tab` is the app's, `settings` is the portal's.
- Mirrors the path as a route segment — `/pl-infra/ai-apps/<uid>/<path>`, or
  `/pl-infra-os/<path>` for the PL Infra OS alias; the bare route for `/` —
  with `window.history.replaceState`. No RSC round trip per in-app click, and
  no extra history entries (the iframe owns in-app history, so Back steps the
  app back and the URL follows). The tab title becomes `<page title> · <app name>`.
- The iframe `src` is `appOrigin + pathname + filtered query`, computed once
  per deployed version (from the URL segments and the page's query on first
  load, or the last reported route). URL updates never reload the frame, and a
  redeploy remount reopens the same subpage and query. Reserved and denylisted
  keys are stripped before they reach the iframe.
- Legacy `?path=<encoded>` links (the pre-segment form) are 308-redirected by
  the frontend proxy to the segment URL: only the pathname of the value is
  kept, every other param survives, and a value that is not a same-origin
  path (or is `/`) lands on the bare app route.
- Login round trip: the frontend proxy keeps the query string in the
  `backlink` for AI Apps routes only (`/pl-infra/ai-apps*`, `/pl-infra-os`),
  so `?settings=deployment` and app params survive login; `PrivyModals` does not
  double-decode it.
- `/pl-infra/ai-apps/<uid>/prd` is the PRD viewer, so an app route literally
  named `/prd` cannot be deep-linked as a segment on that route (it works on
  `/pl-infra-os/prd`).

Apps built with older kits still open at the deep-linked path (it is just the
initial iframe URL); the dashboard URL and title simply don't follow in-app
navigation until the app is redeployed with kit ≥1.10. The kit therefore
requires every route to render on a hard load at its real URL and every page
to set a meaningful `document.title`.

## Data model

```prisma
enum AiAppStatus { IN_DEVELOPMENT  DRAFT  DEPLOYING  READY  ERROR  DELETING  DELETED }

model AiApp {
  uid          String  @unique
  memberUid    String          // primary owner (no FK relation; resolved in service). Extra owners live in AiAppOwner
  appId        String          // business key, unique per owner
  name         String
  description  String?
  prd          String?         // one-pager PRD: inline Markdown/HTML, or an S3 key (ai-app-prds/…) returned as a public URL
  status       AiAppStatus @default(IN_DEVELOPMENT)
  notes        String?         // error detail on failed deploys
  url / httpUrl / host / port  // hosting details from the runner
  deploymentId String?
  s3Key        String?         // last uploaded bundle (lets a member redeploy a draft)
  requiredEnvVars String[]     // env var NAMES the agent declared (draft flow)
  providedEnvVars String[]     // NAMES the member gave values for — values live only on the runner
  kitVersion   String?         // starter-kit version behind the last agent upload (null = pre-1.4 kit)
  agentClient  String?         // AI tool from the connect session's clientName (e.g. "Claude Code")
  agentModel   String?         // model the agent reported for the last upload (self-reported)
  lastDeployedAt DateTime?     // last SUCCESSFUL ship (written only by markReady; null = never shipped)
  failureStream  String?       // 'build' | 'runtime' — which log stream holds the LATEST deploy failure (null = unknown)
  database        Json?         // { enabled, type, host?, port?, name?, user?, credentialsInjected? } — one JSON blob,
                                 // reflects the LAST deploy/draft upload (kitVersion-style); null = not requested.
                                 // Non-sensitive connection metadata only — the password is never stored.
  access              AiAppAccess @default(OPEN)    // OPEN | PRIVATE — see "Per-app access"
  directLinkGateReady Boolean     @default(false)   // true once deployed with the per-app auth sidecar
  publicPaths         String[]    @default([])      // path patterns served without LabOS auth — see "Public endpoints"
  publicPathsGateReady Boolean    @default(false)   // true once deployed with a sidecar that forwards the request path
  announcedAt         DateTime?                     // when the one-time "new AI App" broadcast went out
  deployPhase         String?                       // queued | building | injecting_runtime_config | done | failed — background job checkpoint
  deployAttemptId     String?                       // the deploy attempt that owns the row (job writes are conditioned on it)
  @@unique([memberUid, appId])
}

model AiAppAllowedMember {    // whitelist of a PRIVATE app (kept while OPEN)
  appUid     String           // AiApp.uid (no FK relation)
  memberUid  String
  addedByUid String           // owner or directory admin who added them
  notifiedAt DateTime?        // when they got the "shared with you" notification
  createdAt  DateTime @default(now())
  @@id([appUid, memberUid])
}

enum AiAppConnectStatus { PENDING  APPROVED  DENIED  EXPIRED }

model AiAppConnectSession {     // short-lived connect handshake (replaces AiAppToken)
  uid                  String  @unique   // sessionId in the connect URL
  userCode             String  @unique   // human-readable confirmation code
  clientName           String?           // e.g. "Claude Code" (shown on the page)
  pollToken            String  @unique   // agent's secret to poll/collect the token
  status               AiAppConnectStatus @default(PENDING)
  memberUid            String?           // bound on approval
  deployToken          String? @unique   // short-lived token minted on approval (x-app-token)
  deployTokenExpiresAt DateTime?
  expiresAt            DateTime          // PENDING window (login deadline)
  approvedAt           DateTime?
  lastUsedAt           DateTime?         // last deploy with the token
}

enum AiAppEventType {
  KIT_DOWNLOADED  CONNECT_APPROVED  CONNECT_DENIED
  DRAFT_CREATED   SECRETS_UPDATED
  DEPLOY_STARTED  DEPLOY_SUCCEEDED  DEPLOY_FAILED
  DELETE_STARTED  DELETE_SUCCEEDED  DELETE_FAILED
  PUBLIC_PATHS_UPDATED                          // actor + resulting list; LabOS save or agent upload
}

model AiAppFeedback {         // free-text feedback from the app detail page
  uid       String @unique
  appUid    String             // AiApp.uid (no FK relation, matching the other POC tables)
  memberUid String             // submitter; may submit multiple entries per app
  text      String
  status    AiAppFeedbackStatus @default(NEW)  // NEW | VIEWED | IMPLEMENTED; set by managers or the owner's agent
  createdAt DateTime @default(now())
}

model AiAppEvent {            // append-only audit log — one row per event, never updated
  uid          String @unique
  memberUid    String         // who triggered it
  type         AiAppEventType
  appUid       String?        // set for deploy events (null for KIT_DOWNLOADED)
  appId        String?
  deploymentId String?
  message      String?        // e.g. error detail on DEPLOY_FAILED, url on success
  createdAt    DateTime @default(now())
}
```

Apps are **lazy-created on first deploy** — there is no registration form. (A draft registration counts: it upserts the same record with status `DRAFT`.)

**Response shape:** every AI Apps endpoint (`list`, detail, `events`, and the `deploy` result) returns the primary owner as `member: { uid, name, image }` and omits the raw `memberUid` (the uid lives in `member.uid`, so it isn't duplicated). `memberUid` remains a column on the DB models above. List and detail also return `owners: [{ uid, name, image }]`, primary owner first. The detail endpoint additionally returns `canManage` and `canDelete` — computed server-side so the UI never compares member uids from a possibly stale login cookie.

**Owners:** an app always has at least one owner. `AiApp.memberUid` is the primary owner because deploy lookup, `@@unique([memberUid, appId])`, and deployment keys use it. Extra owners live in `AiAppOwner`. Every owner has the same rights, including delete, teardown, and management of owners and app admins. An owner or a directory admin can add or remove any owner. An owner can remove themselves. Removing the primary owner promotes the oldest remaining co-owner that has no other row with this `appId`. App admins keep their current permissions and cannot delete the app or manage owners.

**Deployment block & failure-detail gating:** every app response (list, detail, deploy/metadata/delete results) replaces the raw `failureStream` column with a `deployment` object:

```jsonc
"deployment": {
  "serving": "latest" | "previous" | "none",  // everyone: what actually serves traffic
  "failureReason": "…",                        // managers only — equals `notes` (runner failure text)
  "failureStream": "build" | "runtime"        // managers only — which log tab holds the failure
}
```

`serving` is derived, never stored: `READY` → `latest`; otherwise `lastDeployedAt` set → `previous` (the app shipped before, and the runner keeps the old release serving through a failed rollout), else `none` (never shipped — strict, since `markReady` is `lastDeployedAt`'s only writer, and a failed deploy never touches it). "Manager" = the app's creator or a directory admin; the list endpoint resolves the requester (like detail) and gates per row with a single admin lookup. Non-managers also get `notes: null` — the runner's failure text can carry stack fragments, image names, and internal hostnames, and the dashboard deliberately shows visitors a completely normal card for failed apps. `failureStream` is classified at failure time from the deploy control flow (S3/bundle and hard runner errors → `build`; after a timeout, the orchestrator record's failure → `build`/`runtime` depending on whether the image built; secrets-injection failures → `runtime`; concurrent-deploy conflicts, timeouts whose outcome could not be confirmed, and stuck-deploy settles → `null`), because the runner's log endpoints only cover the latest *successful* phase. A runner 2xx whose body carries `status: "failed"` is treated as a deploy failure (it used to be silently treated as success).

`AiApp.status` is the current-state snapshot for the dashboard; `AiAppEvent` is the immutable event flow. A row is appended on kit download (`KIT_DOWNLOADED`), on each connect approval/denial (`CONNECT_APPROVED` / `CONNECT_DENIED` — the `userCode` is recorded in `message`), at the start of every deploy (`DEPLOY_STARTED`) and its outcome (`DEPLOY_SUCCEEDED` / `DEPLOY_FAILED`), and likewise for deletes (`DELETE_STARTED` → `DELETE_SUCCEEDED` / `DELETE_FAILED`). Event logging never throws — a logging failure won't break a download, connect, deploy, or delete.

## RBAC

- `ai_apps.read` — view the dashboard (list/detail) and submit feedback on an app. Private apps additionally require being the owner, a directory admin, or whitelisted (see "Per-app access").
- `ai_apps.write` — download the starter kit and deploy.

A member in the audience of a published app can open that one app without either permission (see "Publishing an app to members").

Reading an app's feedback list additionally requires being the app's creator or a
directory admin (`isDirectoryAdmin`) — enforced in `AiAppsService.listFeedback`,
not by a separate permission. The agent feedback routes use the deploy
credential instead (see "Agent feedback access").

Both are seeded in migration `20260623120000_ai_apps` and attached to the **PL Infra Team** policy (`pl_infra_team_pl_internal`), and registered in `access-control-v2.constants.ts` + `access-control-v2.seed.ts`.

## Deploy lifecycle bell notifications

In-app (bell) notifications, all category `AI_APP` (added in migration
`20260811120000_add_ai_app_notification_category`), distinguished by
`metadata.trigger` — the same one-category-many-triggers convention the roadmap
module uses for `GANTRY`. The category is deliberately generic (not
`AI_APP_DEPLOY`) so future non-deploy AI Apps notifications can reuse it instead
of growing a new category per event:

- **New app announcement** (`trigger: 'deploy_succeeded'`) — broadcast to everyone
  holding `ai_apps.read` OR `ai_apps.write` (`PushNotificationsService.create`'s
  `requiredPermissions` fan-out), including the app's own owner.
  - Sent at most once per app, and only while it is `OPEN`. See
    `AiAppsService.announceIfEligible`: `access = OPEN`, `lastDeployedAt` set,
    `announcedAt` null.
  - It fires from `proxyDeploy`'s `markReady` (the first successful deploy of an
    open app) or from `PUT /v1/ai-apps/:uid/access` (a deployed private app opened
    for the first time).
  - The `announcedAt` stamp is a conditional `updateMany`, so concurrent callers
    can't both send.
  - Private apps are never announced. Apps that existed before the access-control
    migration were backfilled with `announcedAt` and are never re-announced.
- **Shared with you** (`trigger: 'access_granted'`) — a private notification to one
  whitelisted member (`recipientUid`), saying the owner gave them access to a private
  app. See `AiAppsService.notifyAllowedMembers`.
  - It is sent only while the app is `PRIVATE` and has shipped (`lastDeployedAt`
    set). It fires from `PUT /v1/ai-apps/:uid/access` right after a save, and from
    `markReady`. So members added to a never-deployed draft are notified on its first
    successful deploy.
  - Each whitelist row carries `notifiedAt`, stamped with a conditional `updateMany`
    before sending. A member is notified at most once while on the list; removing and
    re-adding them creates a fresh row, so they are notified again.
  - Rows saved while the app is `OPEN` start stamped. The open broadcast already
    covered those members, so a later switch to `PRIVATE` doesn't ping them.
- **Deploy failure** (`trigger: 'deploy_failed'`) — private notification to the app's
  **owners** (every owner except the member who deployed), sent from every place a deploy can
  fail: `failDeploy` (S3 upload failure, hard runner error, a 2xx body reporting
  `status: "failed"`, a timeout the orchestrator record reports failed or can't
  confirm, a concurrent-deploy conflict, secrets/database injection
  failure) and `settleStuckDeploy` (a `DEPLOYING` row lazily settled to `ERROR` on
  read). The recipient is always `app.memberUid`, never the acting member — a
  directory admin retrying someone else's failed app must not receive the bell meant
  for the owner.
  - The notification body is deliberately generic ("open the app page for details and
    to retry") — the runner's raw failure text can carry stack fragments and internal
    hostnames, which are manager-only (see `AiAppDeploymentInfo.failureReason` above);
    the owner sees the real reason on the linked app page, not in the bell body.

- **Starter kit update** (`trigger: 'starter_kit_updated'`) — broadcast to everyone
  holding `ai_apps.read` OR `ai_apps.write` when the kit this environment serves gets a
  newer version. See `AiAppsKitUpdateNotificationService`.
  - Runs once per API start (`onApplicationBootstrap`, not awaited, never fails startup).
  - The stored `starter_kit_updated` notifications are the record of what was announced:
    `AI_APPS_STARTER_KIT_VERSION` is sent only when it is newer than every
    `metadata.version` among them, so a restart or a rollback sends nothing.
  - The check and the send run in one transaction holding a Postgres advisory lock
    (`pg_advisory_xact_lock`), so API instances starting together send one notification.
    A failed send stores nothing, and the next start retries.
  - Every environment announces the version it serves, to its own members.
  - Copy: title "Starter Kit v{version} is out", body "See what's new and download the
    latest kit — or ask your agent to update an existing one.", CTA "Get the starter kit". It links to
    `/pl-infra/ai-apps?dialog=addAiApp` (`AI_APPS_ADD_APP_DIALOG_PATH`), which opens the
    Add your AI App modal with the kit version and What's new.

The app notifications link to the app's LabOS detail page (`/pl-infra/ai-apps/{appUid}`, a
frontend-relative path — see `aiAppDetailPath` in `ai-apps.constants.ts`). Copy lives
in `AI_APPS_NOTIFICATION_MESSAGES` (`ai-apps.constants.ts`) so a wording change is a
one-file swap. Notification failures are logged and swallowed — never breaking the
deploy itself.

## Starter kit ZIP

Built by `AiAppsStarterKitService` — text files are generated in-memory; the PL
Design System is embedded as a curated folder (see below):

```
README.md                                      human quick-start
CLAUDE.md / AGENTS.md                          agent build + deploy instructions
.claude/skills/deploy-to-labs/SKILL.md         deploy skill (incl. connect flow, secrets, database provisioning ≥1.6)
.claude/skills/app-metadata/SKILL.md           propose → approve name/description + optional one-pager PRD (kits ≥1.5)
.claude/skills/app-logs/SKILL.md               fetch build/runtime logs to debug failed deploys + runtime errors (kits ≥1.5)
.claude/skills/app-feedback/SKILL.md           read LabOS feedback, mark items VIEWED / IMPLEMENTED (kits ≥1.15)
.claude/skills/pl-design-system/SKILL.md       single UI skill (components + tokens)
.claude/skills/pln-member-context/SKILL.md     how the app gets the signed-in member's identity
.claude/skills/db-migration/SKILL.md           migrate an existing DB onto PLN Postgres — schema + data by default (kits ≥1.8)
.claude/skills/app-analytics/SKILL.md          baseline + custom PostHog events; route sync for subpage deep links (≥1.10; pathname + query, never the hash, addressed to the dashboard origin ≥1.12)
.claude/skills/kit-update/SKILL.md             offer + apply newer kit versions, kit files only, after the member's yes (kits ≥1.17)
pln-app.config.json                            connect/deploy/draft/metadata/logs/feedback/member-context endpoints
                                               (+ appId, appUid, approved appName/appDescription,
                                                database provisioning choice ≥1.6) — NO token
pl-design-system/                              curated PL Design System (files, not a nested zip)
styles/pln-theme.css                           minimal CSS-variable fallback (plain-HTML apps)
styles/FONTS.md                                Inter font guidance
app/                                           minimal runnable Node/Express scaffold (Dockerfile FROM node:22.23.4-bookworm-slim ≥1.19)
.pln-kit/manifest.json                         SHA-256 of every kit-managed file (kits ≥1.17)
```

The kit deliberately exposes **no internal PLN APIs** — only the connect, deploy, draft, metadata, logs, member-context and kit version/update endpoints — and **no token**.

### App Node runtime (kits ≥1.19)

`AI_APPS_APP_NODE_IMAGE` (`node:22.23.4-bookworm-slim`, the same Node release the API image runs) is the single source for the app Node image. The scaffold `app/Dockerfile` starts from it, and `CLAUDE.md`/`AGENTS.md` (build rules and the migration Dockerfile step) tell agents to use it for every Node stage and never Node 20 or older. Kit updates never ship `app/`, so existing apps move at deploy time instead: step 4 of the deploy skill has the agent switch any `FROM node:<N>` with N < 22 to that image, check that the app still runs on Node 22, and tell the member in the deploy summary. It doesn't wait for approval. Non-Node images and Node ≥ 22 are left alone. Deployed apps keep their image until they are redeployed.

### Kit updates (kits ≥1.17)

The agent in an existing kit offers newer kit versions itself (LAB-2723):

- **Check.** `CLAUDE.md`/`AGENTS.md` tell the agent to `GET` `kitVersionEndpoint` once at the start of a chat (no token) and compare `version` with the config's `kitVersion` as integers per segment. It offers the update only when the live version is newer and isn't `declinedKitVersion`. A failed check is silent.
- **Consent.** Nothing is downloaded or changed without the member's yes. A "no" writes `declinedKitVersion` into `pln-app.config.json`, so that version isn't offered again; a newer one is. Asking to "update the kit" always runs the flow.
- **Download.** `kitUpdateEndpoint` needs the deploy credential (`AiAppTokenGuard`), so a member without a valid token approves a connect session first. The ZIP is `buildUpdateZip()`: the full kit minus `app/`.
- **Local edits.** Every kit ships `.pln-kit/manifest.json` (`{ kitVersion, files: { path: sha256 } }`, excluding `app/` and `pln-app.config.json`). The `kit-update` skill compares local files with the installed manifest, lists add/update/remove, names locally edited files and asks a second time before overwriting them.
- **Config merge.** New kit-owned keys (endpoints, `kitVersion`, `notes`) win; `appId`, `appUid`, `appName`, `appDescription`, `appTags`, `database` and unknown local keys are kept; `declinedKitVersion` is dropped. The new manifest is written last.

`kitFiles()` in `AiAppsStarterKitService` is the single list behind the full ZIP, the update ZIP and the manifest — add any new kit file there, never straight into a ZIP. When bumping the version, replace `AI_APPS_STARTER_KIT_WHATS_NEW` (it describes only the current version). Kits up to 1.16 have no check, so their members still update by downloading from LabOS.

### Bundled PL Design System

Members no longer hand-roll UI. The kit ships the curated **PL Design System** as
a ready-to-use `pl-design-system/` folder (no nested zip for the agent to unpack).
Source is a slimmed copy of `pl-network-design-system` (`@plnetwork/design-system`):
React + Tailwind v4, semantic tokens only.

```
pl-design-system/
  USAGE.md                 how to consume in a Next.js + Tailwind v4 app
  guidelines.md            design rules (semantic tokens, page recipes, do/don't)
  README.md                foundations + full page-recipe snippets
  components/              React components (.tsx) + public barrel index.ts
                           (Button, EntityCard, PageShell, Tag, Badge, Table,
                           Tabs, FilterPanel, Modal, Drawer, MemberCard, …)
  tokens/                  tokens.css + tailwind-theme.css + tokens.ts
  lib/cn.ts                tailwind-merge class joiner
```

Agents copy the folder into `app/pl-design-system/`, wire Tailwind with
`@source "../pl-design-system/components"`, and import components relatively.
No font files are bundled — Inter is loaded via `next/font` or CDN.

The curated tree lives at `apps/web-api/src/ai-apps/assets/pl-design-system/`
(kit overlays: `USAGE.md`, `guidelines.kit.md`). It is registered as a build
asset in `apps/web-api/project.json`, so `nx build` copies it to
`dist/apps/web-api/ai-apps/assets/pl-design-system/`. At download time
`AiAppsStarterKitService` walks that folder into the kit ZIP. If the asset is
ever missing at runtime, the kit still downloads — just without the design
system (a warning is logged).

Excluded from the kit: Storybook, foundations/pages stories, GAP/AUDIT docs,
and the DS package.json. The agent loads `.claude/skills/pl-design-system` for
UI work and follows `AGENTS.md` / `CLAUDE.md` for deploy, secrets, and iframe rules.

## Configuration (env)

| Var | Default | Notes |
|-----|---------|-------|
| `AI_APPS_RUNNER_URL` | `https://sandbox-runner.plnetwork.io` | Sandbox runner base URL |
| `AI_APPS_RUNNER_TOKEN` | _(empty)_ | **Required** for real deploys; `x-runner-token` to the runner |
| `AI_APPS_S3_BUCKET` | _(empty)_ | **Required** for real deploys; bucket the runner reads app bundles from (e.g. `sandbox-apps-pln-dev-013228333448`) |
| `AI_APPS_APP_DOMAIN` | `os.pl.xyz` | Base domain deployed apps are served under (app URL = `https://<appId>.<domain>`); must match the runner's `DEFAULT_DOMAIN_SUFFIX` for the environment |
| `AI_APPS_BASE_URL` | `https://api.plnetwork.io` | Public base URL of this API; the agent-facing endpoint URLs written into the kit (deploy/connect/draft/member context) are derived from it as `<base>/v1/ai-apps/<endpoint>` |
| `AI_APPS_DEPLOY_ENDPOINT` / `AI_APPS_CONNECT_ENDPOINT` / `AI_APPS_DRAFT_ENDPOINT` / `AI_APPS_ME_ENDPOINT` / `AI_APPS_METADATA_ENDPOINT` / `AI_APPS_BUILD_LOGS_ENDPOINT` / `AI_APPS_RUNTIME_LOGS_ENDPOINT` | _derived from `AI_APPS_BASE_URL`_ | Optional per-endpoint overrides; rarely needed. The metadata and logs endpoints are templates with a literal `{appUid}` placeholder the agent substitutes |
| `AI_APPS_PRD_S3_BUCKET` | _`AI_APPS_S3_BUCKET`_ | Bucket for uploaded PRD files (`ai-app-prds/<appId>/<uuid>.<ext>`); defaults to the app-bundle bucket so no extra IAM is needed |
| `AI_APPS_PRD_PUBLIC_BASE_URL` | _(empty)_ | Optional CDN/public base URL used when turning a stored PRD key into the URL returned in `prd`; falls back to the standard S3 URL |
| `AI_APPS_PORTAL_URL` | `https://directory.plnetwork.io` | Base URL of the LabOS portal hosting the connect/approval page (used to build `connectUrl` and `appPageUrl`) |
| `AI_APPS_RUNNER_PROJECT` | `default` | Project scope of the runner's secrets API (`/v1/projects/<project>/secrets`) |
| `AI_APPS_RUNNER_ENVIRONMENT` | `prod` | Environment label for the runner secrets/deployments API. **Must match the environment the runner's `/deploy` build registers under** (its helm release is `<environment>-<appId>`; the legacy-compat build path registers as `sandbox`) — a mismatch makes the secrets-injection deploy collide with the build's release |
| `AI_APPS_HELM_LOCK_RETRIES` / `AI_APPS_HELM_LOCK_RETRY_INTERVAL_MS` | `8` / `15000` | Retry budget when the secrets-injection deployment hits `409 helm_release_locked` (another Helm operation on the release, e.g. an auth-gate refresh) — see "Helm-lock retry" above |
| `AI_APPS_DEPLOY_POLL_INTERVAL_MS` / `AI_APPS_DEPLOY_REGISTER_GRACE_MS` / `AI_APPS_DEPLOY_POLL_DEADLINE_MS` | `10000` / `120000` / stuck window − 2 min | Waiting for the orchestrator's deployment record after an uncertain `/deploy` error: poll interval, how long the record may take to appear, and the overall deadline from the start of the attempt (keep it under `AI_APPS_DEPLOY_STUCK_MINUTES`) — see "Timeout handling" above |
| `AI_APPS_DEPLOY_JOB_CONCURRENCY` / `AI_APPS_DEPLOY_JOB_TIMEOUT_MS` | `5` / `1500000` | Background deploy jobs processed at once per API replica, and the Bull job timeout (a backstop above the pipeline's worst case) — see "Background deploy job & status endpoint". The queue uses the shared Bull Redis (`QUEUE_REDIS_WITH_TLS`) |
| `AI_APPS_RUNNER_DEPLOY_TIMEOUT_MS` | `120000` | Request timeout of the runner `/deploy` call; hitting it is an uncertain answer, settled from the orchestrator record |
| `AI_APPS_DEPLOY_POLL_INTERVAL_SEC` | `10` | `pollIntervalSec` returned with every `202` deploy response |
| `AI_APPS_DEPLOYMENT_STATUS_ENDPOINT` | _derived from `AI_APPS_BASE_URL`_ | Optional override of the status URL template (`{appUid}`/`{deploymentId}`), returned filled in as `statusEndpoint` and shipped in the kit config |
| `AI_APPS_ANALYTICS_ENDPOINT` | _derived from `AI_APPS_BASE_URL`_ | Optional override for the `POST /v1/ai-apps/track` URL written into the kit as `analyticsEndpoint` — see "Product analytics for deployed apps" above |
| `AI_APPS_KIT_VERSION_ENDPOINT` / `AI_APPS_KIT_UPDATE_ENDPOINT` | _derived from `AI_APPS_BASE_URL`_ | Optional overrides for the `starter-kit/version` and `starter-kit/update` URLs written into the kit as `kitVersionEndpoint`/`kitUpdateEndpoint` |

S3 uploads reuse the shared `AwsService`, so the standard `AWS_REGION` / `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` credentials must also be present. Product analytics reuses the existing `POSTHOG_API_KEY` / `POSTHOG_HOST` (see `AnalyticsService`) — no separate PostHog project or key.

## Code map

- `apps/web-api/src/ai-apps/` — module, controller, services (incl. `ai-apps-connect.service.ts`), guard, DTOs, constants.
- `apps/web-api/prisma/schema.prisma` — `AiApp`, `AiAppConnectSession`, `AiAppEvent`, enums `AiAppStatus`/`AiAppConnectStatus`/`AiAppEventType`.
- `apps/web-api/prisma/migrations/20260623120000_ai_apps/` — tables + permission seed.
- `apps/web-api/prisma/migrations/20260623150000_ai_app_events/` — event log table.
- `apps/web-api/prisma/migrations/20260625120000_ai_apps_delete/` — `DELETING`/`DELETED` + delete event enum values.
- `apps/web-api/prisma/migrations/20260630120000_ai_apps_connect/` — connect session table + connect event values; drops `AiAppToken`.
- `apps/web-api/prisma/migrations/20260707120000_ai_apps_draft_secrets/` — `DRAFT` status, `s3Key`/`requiredEnvVars`/`providedEnvVars`, draft/secrets event values.
- `apps/web-api/prisma/migrations/20260714120000_ai_apps_upload_meta/` — `kitVersion`/`agentClient`/`agentModel` columns (self-reported metadata about the last agent upload).
- `apps/web-api/prisma/migrations/20260715120000_ai_apps_editable_metadata/` — `prd` column (one-pager PRD).
- `apps/web-api/prisma/migrations/20260730120000_ai_apps_database_provisioning/` — single `database` JSON column: provisioning request + non-sensitive connection metadata (agent-driven database provisioning).
- `apps/web-api/prisma/migrations/20260922180000_ai_apps_access_control/` — `AiAppAccess` enum + `access` column (existing rows backfilled `OPEN`, default `PRIVATE`), `directLinkGateReady`, `announcedAt` (backfilled), `AiAppAllowedMember` whitelist table.
- `apps/web-api/prisma/migrations/20260924120000_ai_apps_open_by_default/` — `access` column default back to `OPEN` (existing rows unchanged).
- `apps/web-api/prisma/migrations/20260923120000_ai_apps_public_paths/` — `publicPaths` + `publicPathsGateReady` columns, `PUBLIC_PATHS_UPDATED` event value.
- `apps/web-api/src/ai-apps/ai-apps-access.service.ts` + `dto/ai-app-access.dto.ts` — access management, whitelist member search, public-path management, and the sidecar `access-check` decision (visibility rule: `AiAppsService.canViewApp`).
- `apps/web-api/prisma/migrations/20260930150000_ai_apps_deploy_phase/` — `deployPhase` + `deployAttemptId` on `AiApp` and `AiAppTarget` (background deploy job).
- `apps/web-api/src/ai-apps/ai-apps-deploy.processor.ts` — Bull processor of the `ai-apps-deploy` queue (`AiAppsService.runDeployJob`); `ai-apps-deploy-queue.spec-helper.ts` is the test harness for specs that hand-roll prisma mocks.
- `apps/web-api/src/ai-apps/ai-apps-public-paths.ts` — public path pattern validation, request-path normalization and matching.
- `apps/web-api/src/ai-apps/dto/track-event.dto.ts` + `AiAppsService.trackAppEvent`/`resolveAppFromOrigin`/`sanitizeTrackProperties` — `POST /v1/ai-apps/track`, forwarding via the shared `AnalyticsService`/`PostHogProvider` (see "Product analytics for deployed apps" above). No dedicated migration — reuses the existing `AiApp` table for attribution lookups only.
- LabOS UI (`pln-directory-portal-v2`): `app/pl-infra/ai-apps/connect/page.tsx` + `components/page/ai-apps/AiAppsConnectPage/` — the approval page; connect calls in `services/ai-apps/ai-apps.service.ts`.
- `.claude/skills/ai-apps/SKILL.md` — agent guidance for working on this feature.

## Out of scope (POC)

- The dashboard UI (built later in `pln-directory-portal-v2`).
- Connectors, per-app co-editors (the whitelist grants viewing only), build logs streaming.
- Reusable/long-lived deploy tokens — replaced by the short-lived connect flow.
