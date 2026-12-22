# ai-apps Specification

## Purpose

A deployed AI app signs a member in with an app session. The API refuses a LabOS member token that arrives from an AI app origin on every route except the three app-facing routes.

## Requirements

### Requirement: App session tokens stay on the app-facing routes

The system SHALL accept an app session token on `GET /v1/ai-apps/me`, `POST /v1/ai-apps/track` and `GET /v1/ai-apps/access-check`. The system SHALL answer 401 when an app session token is sent to any other route, before a guard or an auth-service call. The system SHALL log `ai_app_session_disallowed_route` with the app id and the route.

#### Scenario: An app session token reaches the member routes

- **WHEN** a request carries an app session token to `GET /v1/ai-apps/me`, `POST /v1/ai-apps/track` or `GET /v1/ai-apps/access-check`
- **THEN** `AiAppSessionScopeMiddleware` does not answer 401

#### Scenario: An app session token on another route is refused

- **WHEN** a request carries an app session token to any other route
- **THEN** the response status is 401
- **AND** the log event is `ai_app_session_disallowed_route`

### Requirement: A LabOS token from an AI app origin is refused

The system SHALL answer 401 when a request `Origin` is a deployed AI app and the request carries a LabOS member token. The token MAY be an `Authorization: Bearer` value or an `authToken` cookie. The system SHALL log `ai_app_origin_labos_token` with the app id and the route. The system SHALL apply this only on routes that `AiAppSessionScopeMiddleware` covers. `GET /v1/ai-apps/me`, `POST /v1/ai-apps/track` and `GET /v1/ai-apps/access-check` stay out of that middleware.

#### Scenario: A LabOS bearer from an app origin is refused

- **WHEN** a request from `https://<appId>.<AI_APPS_APP_DOMAIN>` carries a LabOS member token as `Authorization: Bearer` to a route other than `/v1/ai-apps/me`, `/v1/ai-apps/track` and `/v1/ai-apps/access-check`
- **THEN** the response status is 401
- **AND** the body message is `LabOS member tokens are not accepted from an AI app origin`
- **AND** the log event is `ai_app_origin_labos_token`

#### Scenario: A LabOS cookie from an app origin is refused

- **WHEN** the same request carries the LabOS member token only as an `authToken` cookie
- **THEN** the response status is 401
- **AND** the log event is `ai_app_origin_labos_token`

#### Scenario: An app origin with no token is not refused here

- **WHEN** a request from an AI app origin carries no token
- **THEN** `AiAppSessionScopeMiddleware` calls the next handler

### Requirement: A LabOS-origin request is unchanged

The system SHALL NOT refuse a LabOS member token when the request `Origin` is the LabOS portal or another reserved platform host. The events submission host `irl` (`https://irl.os.pl.xyz`) is a reserved platform host. The system SHALL NOT refuse a LabOS member token when the request has no `Origin` header.

#### Scenario: The LabOS portal sends its own token

- **WHEN** a request from the LabOS origin carries a LabOS member token as Bearer or as an `authToken` cookie
- **THEN** `AiAppSessionScopeMiddleware` calls the next handler
- **AND** it does not log `ai_app_origin_labos_token`

#### Scenario: The events site sends a member token

- **WHEN** a request from `https://irl.os.pl.xyz` carries a LabOS member token as Bearer or as an `authToken` cookie
- **THEN** `AiAppSessionScopeMiddleware` calls the next handler
- **AND** it does not log `ai_app_origin_labos_token`

### Requirement: AI App events reach PostHog with any analytics provider

The system SHALL send each `ai_app_*` event from `POST /v1/ai-apps/track` to PostHog when `ANALYTICS_PROVIDER` is not `posthog` and `POSTHOG_API_KEY` and `POSTHOG_HOST` are set. The system SHALL also send the event to the selected provider. Server events named `ai_apps_*` SHALL stay on the selected provider only.

#### Scenario: Database provider still reaches PostHog

- **GIVEN** `ANALYTICS_PROVIDER` is `db` and PostHog is configured
- **WHEN** an AI app sends `ai_app_opened` to `POST /v1/ai-apps/track`
- **THEN** PostHog gets `ai_app_opened`
- **AND** the database provider also gets `ai_app_opened`

#### Scenario: A server AI Apps event stays on the selected provider

- **GIVEN** `ANALYTICS_PROVIDER` is `db` and PostHog is configured
- **WHEN** the server sends `ai_apps_agent_feedback_submitted`
- **THEN** only the database provider gets the event

### Requirement: Member context carries the member's roles and permissions

The system SHALL include `member.roles`, `member.permissions` and `member.permissionItems` in every `GET /v1/ai-apps/me` response. `roles` SHALL be a list of `{ uid, code, name, description }`, one for each Access Control V2 policy assigned to the member, where `uid` is the policy uid. `permissions` SHALL be the sorted list of the member's effective permission codes, from policies and from direct grants. `permissionItems` SHALL have one `{ uid, code, description }` for each code in `permissions`, in the same order. Each list SHALL be empty when the member has none. The system SHALL read them on each call and SHALL NOT cache them. The system SHALL NOT share policy groups or permission modules. The other fields of the response SHALL stay the same.

#### Scenario: A member with a policy gets the role and its permissions

- **GIVEN** a member with the policy `directory_admin_pl_internal`
- **WHEN** an AI app calls `GET /v1/ai-apps/me` for that member
- **THEN** `member.roles` has an item with `code: "directory_admin_pl_internal"`, `name: "Directory Admin / PL Internal"`, the policy `uid` and its `description`
- **AND** `member.permissions` has the permission codes of that policy
- **AND** `member.permissionItems` has the `uid` and `description` of each of those codes

#### Scenario: A member with no roles gets empty lists

- **GIVEN** a member with no policy and no direct permission
- **WHEN** an AI app calls `GET /v1/ai-apps/me` for that member
- **THEN** `member.roles` is `[]`
- **AND** `member.permissions` is `[]`
- **AND** `member.permissionItems` is `[]`

#### Scenario: A role change shows on the next call

- **GIVEN** an admin removed a policy from a member in the Back Office
- **WHEN** the member opens the app again
- **THEN** `member.roles` and `member.permissions` no longer have that policy and its permissions

#### Scenario: A testing user gets empty lists

- **WHEN** a Preview testing session calls `GET /v1/ai-apps/me`
- **THEN** `member.roles` is `[]`
- **AND** `member.permissions` is `[]`
- **AND** `member.permissionItems` is `[]`

#### Scenario: A failed access lookup fails the request

- **GIVEN** the access lookup throws
- **WHEN** an AI app calls `GET /v1/ai-apps/me`
- **THEN** the request fails
- **AND** the response does not carry empty role and permission lists

### Requirement: An app can publish how to call it at /api

An AI App MAY serve `GET /api` as plain text or Markdown. The page SHOULD list the base path, then each endpoint with its method, path, one line on what it does, and who may call it. The platform SHALL NOT check that the page exists. An agent reads the page with `call_ai_app`.

#### Scenario: An app does not serve /api

- **WHEN** an app has no `/api` page
- **THEN** the app still runs
- **AND** the platform does not reject the app for the missing page

### Requirement: The starter kit tells app servers to refuse writes from read-only agents

The member-context skill SHALL tell the app server to refuse a change when the member-context response has `isAgent` true and `agentAccess` is not `write`. A missing, empty, or unknown `agentAccess` SHALL be treated as not write. A change SHALL mean a create, update, or delete. The skill SHALL say a browser visit has no `isAgent` and the agent rule does not apply. The skill SHALL say the server reads `isAgent` and `agentAccess` from member context using the `authToken` cookie. The auth gate copies an agent `Authorization: Bearer` session into that cookie. The skill SHALL say a write agent may change data only when that member could make the same change. The skill SHALL NOT say that member identity must not gate changes.

#### Scenario: A read-only agent sends a change

- **WHEN** the member-context response has `isAgent` true and `agentAccess` `read`
- **THEN** the skill tells the server to refuse the change and write nothing

#### Scenario: An agent with write access sends a change

- **WHEN** the member-context response has `isAgent` true and `agentAccess` `write`
- **THEN** the skill tells the server to allow the change when that member could make it

#### Scenario: A member uses the app in a browser

- **WHEN** the member-context response has no `isAgent`
- **THEN** the skill says the agent rule does not apply

#### Scenario: An agent session has no agentAccess

- **WHEN** the member-context response has `isAgent` true and no `agentAccess`
- **THEN** the skill tells the server to refuse the change

### Requirement: An app can have more than one owner

The system SHALL keep the primary owner on `AiApp.memberUid`. The system SHALL store each additional owner as `AiAppOwner` (`appUid`, `memberUid`, `addedByUid`, `createdAt`), unique on `(appUid, memberUid)`. Every owner SHALL have the same rights, including delete, teardown, and management of owners and app admins. An owner or a directory admin SHALL add or remove any owner. An owner MAY remove themselves. The system SHALL refuse a removal that would leave the app with no owner. When the primary owner is removed, the system SHALL set `AiApp.memberUid` to the oldest remaining co-owner that has no other `AiApp` row with this `appId`. List and detail responses SHALL include `owners: [{ uid, name, image }]`, primary owner first, and SHALL keep `member` as the primary owner. `POST /v1/ai-apps/:uid/owners` and `DELETE /v1/ai-apps/:uid/owners/:memberUid` SHALL return `{ owners }`. An app admin SHALL receive HTTP 403 on those routes. Adding an owner who is an app admin SHALL remove the app admin row. Agent deploy and draft events SHALL record the connected member, not the primary owner. A feedback closing note SHALL be stored as written by the connected member. Deploy-failure, new-comment, and reply notifications SHALL go to every owner except the member who did the action. The system SHALL record an `ACCESS_UPDATED` event when an owner or an app admin is added or removed.

#### Scenario: A co-owner deploys and deletes

- **GIVEN** a member who is a co-owner of an existing app
- **WHEN** that member deploys from the agent or deletes the app
- **THEN** the system accepts the change on the same app
- **AND** the deploy event names the co-owner

#### Scenario: The primary owner is removed

- **GIVEN** an app with a primary owner and one co-owner
- **WHEN** an owner removes the primary owner
- **THEN** the co-owner becomes `AiApp.memberUid`
- **AND** the app still has one owner

#### Scenario: The last owner cannot be removed

- **WHEN** an owner tries to remove the only remaining owner
- **THEN** the system responds with HTTP 400

#### Scenario: An app admin manages owners

- **WHEN** an app admin calls an owner route
- **THEN** the system responds with HTTP 403

### Requirement: An app admin can manage one app

The system SHALL store an app admin as `AiAppAdmin` (`appUid`, `memberUid`, `addedByUid`, `createdAt`), unique on `(appUid, memberUid)`. An app admin SHALL be able to manage access, the production audience, deploys, secrets, deployment keys, logs, feedback, and testing users for that app. An app admin SHALL NOT delete the app or tear down a deployment. Metrics and the auth-gate rollout SHALL stay directory-admin only. Only an owner or a directory admin SHALL grant or revoke an app admin. An owner SHALL NOT be added as an app admin. The member SHALL exist and SHALL NOT be deleted. A connect token for an app admin SHALL deploy, read logs, and edit the owner's existing non-deleted app with that `appId`. The deploy SHALL NOT change `AiApp.memberUid`. List and detail responses SHALL include `canManage` and `canDelete`. `canDelete` SHALL be true only for an owner or a directory admin.

#### Scenario: An app admin deploys and manages access

- **GIVEN** a member who is an app admin of an existing app
- **WHEN** that member deploys, changes access, or saves the audience lists
- **THEN** the system accepts the change on the owner's app

#### Scenario: An app admin deletes or tears down

- **WHEN** an app admin calls delete or teardown
- **THEN** the system responds with HTTP 403

#### Scenario: A private-list member calls the audience routes

- **GIVEN** a member who is on the private list and is not an app admin
- **WHEN** that member calls the audience routes
- **THEN** the system responds with HTTP 403

### Requirement: LabOS can save the production audience lists

`GET` and `PUT /v1/ai-apps/:uid/audience` SHALL be available to a member who can manage the app. The put body SHALL be `policyCodes`, `permissionCodes`, and `memberUids`. The save SHALL leave path, icon, More, and top navigation unchanged. `GET /v1/ai-apps/:uid/audience/options` SHALL return policy code and name, excluding hidden policies, and permission code and description. `GET /v1/ai-apps/:uid/audience/members` SHALL search approved members and SHALL NOT require AI Apps access. These routes SHALL NOT use `AdminAuthGuard`.

#### Scenario: An audience save omits presentation fields

- **WHEN** a manager saves policy, permission, and member lists
- **THEN** the stored path and icon stay the same
