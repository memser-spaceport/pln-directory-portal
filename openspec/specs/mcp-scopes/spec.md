# mcp-scopes Specification

## Purpose

MCP agents reach LabOS only through a reviewed allowlist. Every tool belongs to one scope; each MCP connection sets each scope to none, read or write; admins cap each scope for everyone. Refused calls tell the agent why and link the member to the exact setting.

## Requirements

### Requirement: Every MCP tool belongs to one scope
The MCP server SHALL define, in one code registry, each scope (key, label, priority order, default admin maximum level) and, for each tool, its scope and level (`read` or `write`). `whoami` SHALL be the only tool outside the registry's scopes, and it SHALL always be listed. A tool not in the registry SHALL NOT be listed or callable. Member RBAC visibility (investor DB, forum read, forum write) SHALL still apply on top of scopes.

#### Scenario: Unregistered tool is never exposed
- **WHEN** a tool definition exists in code but has no registry entry
- **THEN** no connection lists it and a call to it returns "tool not found"

#### Scenario: RBAC still applies
- **WHEN** a connection's `investors` level is `read` but the member lacks `investor_db.view`
- **THEN** no investor tools are listed

### Requirement: Each connection has its own scope levels
Each MCP authorization SHALL store one level per scope: `none`, `read` or `write`. A scope with no stored level SHALL behave as `read`, capped by the admin maximum. Changing one connection SHALL NOT change any other connection, including another connection of the same member to the same client.

#### Scenario: Two connections stay independent
- **WHEN** a member sets `forum` to `none` on connection A
- **THEN** connection B of the same member still lists the forum tools

### Requirement: Only approved members can connect an agent

`mcp.connect` SHALL be granted by the founder, unassigned, and investor policies, and by Directory Admin and PL Infra. `job_aspirant` SHALL NOT grant it. Effective access SHALL include `mcp.connect` only when the member's approval state is `APPROVED`. A member who is `PENDING`, `VERIFIED`, or `REJECTED` SHALL NOT see MCP in Settings and SHALL NOT be able to connect or call tools, even when a policy lists `mcp.connect`.

#### Scenario: An approved founder

- **WHEN** an approved member holds a founder policy
- **THEN** Settings shows MCP connections and the member can approve an agent

#### Scenario: LinkedIn Verified

- **WHEN** a member's approval state is `VERIFIED` and the member holds a founder policy
- **THEN** effective access does not include `mcp.connect`

#### Scenario: Job Aspirant

- **WHEN** a member holds only `job_aspirant`
- **THEN** effective access does not include `mcp.connect`

### Requirement: New connections start read only
On consent approval, the server SHALL store `read` for every scope, or `none` where the admin maximum is `none`, whatever `allowChanges` the request sends. When the approve request sends `acknowledgedContactDetails: true`, the server SHALL store `contactAckAt` on the authorization.

#### Scenario: allowChanges is ignored
- **WHEN** a member approves a client with `allowChanges: true`
- **THEN** the new connection has no scope at `write` and lists no write tool as callable

#### Scenario: Contact acknowledgement is recorded
- **WHEN** a member approves with `acknowledgedContactDetails: true`
- **THEN** the authorization's `contactAckAt` is set to the approval time

### Requirement: Admins cap each scope for everyone
Admins SHALL be able to read and set a maximum level (`none`, `read`, `write`) per scope through `GET` and `PUT /v1/admin/mcp/scopes`, guarded by `AdminAuthGuard`. A scope with no stored setting SHALL use the registry default. The effective level of a connection's scope SHALL be the lower of its stored level and the admin maximum, evaluated on every MCP request, without reconnecting. Stored connection levels SHALL NOT be rewritten when an admin lowers a maximum.

#### Scenario: Admin turns a scope off
- **WHEN** an admin sets `forum` to `none`
- **THEN** on the next request no connection lists forum tools, and a call to `get_forum_thread` returns a refusal saying Forum is turned off by LabOS admins, with no link

#### Scenario: Admin restores a scope
- **WHEN** an admin raises `forum` back to `read` after lowering it to `none`
- **THEN** connections that had `forum` at `read` list the forum tools again

#### Scenario: Unknown scope or level
- **WHEN** an admin sends a scope key that isn't in the registry, or a level outside `none`/`read`/`write`
- **THEN** the request fails with 400 and nothing is stored

### Requirement: Tool listing and calls honour effective levels
For each request the server SHALL list a tool only when its scope's effective level is at least the tool's level, with one exception: a `write` tool SHALL also be listed when the connection's effective level is `read` and the scope's maximum for this member is `write`. That tool's description SHALL start with a note that it needs write access the member can allow in LabOS. Calls SHALL be checked again at execution time.

#### Scenario: Read level lists read tools only as callable
- **WHEN** a connection has `ai_apps` at `read` and admins allow `write`
- **THEN** `list_ai_app_feedback` is listed, `update_ai_app_feedback_status` is listed with the needs-write note, and calling it returns the needs-write refusal

#### Scenario: None hides the scope
- **WHEN** a connection has `search` at `none`
- **THEN** no search tool is listed, and a call to `search_members` returns a refusal naming Search with a link to `/settings/mcp?request=<id>`

#### Scenario: Toggle store unavailable
- **WHEN** scope settings can't be read for a request
- **THEN** the request fails closed: only `whoami` is listed and every other call is refused

### Requirement: Refusals explain themselves and link to the fix
A call refused for a member-fixable reason (`needs_write` or `scope_none`) SHALL return `isError` with text naming the scope and level needed, plus a link `<WEB_UI_BASE_URL>/settings/mcp?request=<id>`. A call refused because of the admin maximum SHALL say the feature is turned off by LabOS admins and SHALL have no link. Every refusal SHALL emit PostHog `mcp-tool-refused` with `toolName`, `scope`, `reason` (`needs_write`, `scope_none`, `admin_off`) and `authorizationUid`. Every refusal SHALL also send the tool's per-tool event with `result: refused` and the `reason`. The agent SHALL NOT be able to change levels through MCP.

#### Scenario: Needs-write refusal
- **WHEN** a read-level connection calls `submit_warm_path_note`
- **THEN** the result is an error that says it needs write on "Investors and warm intros" and contains a `/settings/mcp?request=` link, and nothing is written
- **AND** PostHog gets `mcp-tool-refused` and `mcp-submit-warm-path-note-called` with `result: refused` and `reason: needs_write`

### Requirement: Access requests carry a refusal to Settings
Each member-fixable refusal SHALL create an `McpAccessRequest` (authorization, scope, requested level, tool name), or reuse an open one for the same authorization and scope created within the last 24 hours. `GET /v1/mcp/access-requests/:uid` SHALL return `{ uid, authorizationUid, scope, level, toolName, status, createdAt }` only to the authorization's member, with status `open`, `resolved`, or `expired` (open for more than 7 days). Saving levels that meet the request through the connection's PATCH with that `requestUid` SHALL mark it resolved.

#### Scenario: Another member opens the link
- **WHEN** a member opens an access request that belongs to another member's connection
- **THEN** the response is 404

#### Scenario: Refusals in a loop
- **WHEN** an agent hits the same needs-write refusal ten times within an hour
- **THEN** one access request exists and every refusal links to it

#### Scenario: Request resolved by saving
- **WHEN** the member saves `forum: write` with the request's uid
- **THEN** the request becomes `resolved` and the next forum write call is allowed

### Requirement: The connection list carries status and scopes
`GET /v1/mcp/authorizations` SHALL return, for each active connection: `uid`, `clientName`, `connectedAt`, `lastUsedAt`, `status`, and `scopes` in registry order, each `{ key, label, level, maxLevel, registryMax, lock }`. `level` SHALL be the effective level. `maxLevel` SHALL be the highest level the member may set. `registryMax` SHALL be what the scope's tools allow before admin caps. `lock` SHALL be `admin` when the admin maximum is lower than the registry maximum, otherwise `null`. Status SHALL be `signin_expired` when a refresh would be refused, otherwise `not_used` when never used, `active` when used within 14 days, else `idle`. A service account connection SHALL NOT be `signin_expired` because of the 7-day idle limit or the 30-day maximum. Scopes with no tools SHALL be omitted.

#### Scenario: Admin-locked scope in the list
- **WHEN** admins cap `forum` at `read`
- **THEN** each connection's forum entry has `maxLevel: 'read'` and `lock: 'admin'`

#### Scenario: Expired sign-in
- **WHEN** a connection was last used 8 days ago
- **THEN** its status is `signin_expired`

#### Scenario: Service account past the idle limit
- **WHEN** a service account connection was last used 8 days ago
- **THEN** its status is not `signin_expired`

### Requirement: Members save a connection's levels in one call
`PATCH /v1/mcp/authorizations/:uid/scopes` with `{ levels: { [scope]: level }, requestUid? }` SHALL save all given levels atomically for the caller's own active connection and return the updated connection item. It SHALL emit `mcp-scope-levels-updated` with the changed scopes and whether a request was resolved.

#### Scenario: Level above the maximum
- **WHEN** a member sends `forum: write` while admins cap `forum` at `read`
- **THEN** the request fails with 409 and none of the sent levels are stored

#### Scenario: Not the member's connection
- **WHEN** the uid is revoked, unknown, or another member's
- **THEN** the request fails with 404

#### Scenario: Bad body
- **WHEN** the body names an unknown scope or an invalid level
- **THEN** the request fails with 400 and nothing is stored

### Requirement: Existing grants keep working after migration
The migration SHALL set `investors` and `ai_apps` to `write` for authorizations with `canWrite = true`, and leave every other scope at the `read` default. AI-app agent sessions and member proofs SHALL take `agentAccess` / `access` from the connection's effective `ai_apps` level (`write` → `write`, otherwise `read`).

#### Scenario: A grant that allowed changes
- **WHEN** an authorization had `canWrite = true` before the migration
- **THEN** it can still call `update_ai_app_feedback_status` and `submit_warm_path_note`, and cannot call anything it couldn't call before

### Requirement: Agents read the news feed under the news scope

The MCP server SHALL offer `list_news` and `get_news_item` in the `news` scope at level `read`. `list_news` SHALL return compact rows `{ uid, title, summary, eventType, eventDate, teamUid, teamName, url }`, where `url` opens the story in LabOS, plus `{ feed, page, hasMore }`; it SHALL NOT return upvote or viewer fields. With `feed: latest` (the default) it SHALL return Home → Latest order for the given search, page and limit (at most 25). With `feed: for_you` it SHALL return the latest story for each of the member's For You teams, and SHALL return Latest with `feed: latest` when there are none. With `teamUid` it SHALL return only that team's news. `get_news_item` SHALL return one story with its source link, and an unknown uid SHALL be an error result.

#### Scenario: For You without picks

- **WHEN** a member with no For You teams calls `list_news` with `feed: for_you`
- **THEN** the result is the Latest feed and says `feed: latest`

#### Scenario: News scope off

- **WHEN** a connection has `news` at `none`
- **THEN** neither news tool is listed

### Requirement: Agents post team news and edit their own profile

The `news` scope SHALL also offer `post_team_news` at `write`, which posts news for one of the member's teams with the same checks as the team page (team member or directory admin, active team, safe link, no duplicate link for the team). A new `profile` scope ("Your profile") SHALL offer `get_my_profile` at `read` and `update_my_profile` at `write`. `update_my_profile` SHALL accept bio, moreDetails, the social handles (including bluesky), officeHours, openToWork, jobSearchStatus, skills (existing skill titles), name, currentCompany, teamOrProjectURL, plnFriend, plnStartDate, and city, region and country. It SHALL reject email and any other field without changing anything, and SHALL run the normal member post-update actions.

#### Scenario: Blocked profile field

- **WHEN** an agent calls `update_my_profile` with `bio` and `email`
- **THEN** the call fails, naming `email` as a field an agent can't change, and the profile is unchanged (the bio is not saved either)

#### Scenario: Posting for another team

- **WHEN** an agent posts news for a team the member does not belong to
- **THEN** the call fails and nothing is posted

### Requirement: Agents RSVP to events for the member

The `events` scope SHALL offer `rsvp_event` and `cancel_event_rsvp` at `write`. Both SHALL act only on the calling member's own guest record for one upcoming event, through the same guest service as the IRL gathering page, and SHALL require `irlg.going.write` or directory admin, like the page's RSVP routes. `rsvp_event` SHALL use the member's main team unless the agent names another of the member's teams, SHALL keep the member's own telegram and office hours, and SHALL change nothing when the member is already going. `cancel_event_rsvp` SHALL remove only that event's guest row and SHALL change nothing when the member is not going. Both SHALL refuse events that have ended or have no gathering; `rsvp_event` SHALL also refuse invite-only events unless the member is a directory admin or already a guest, as the event page hides them; and SHALL refuse any argument other than `eventUid` (and `teamUid` for `rsvp_event`) without writing.

#### Scenario: RSVP twice

- **WHEN** an agent calls `rsvp_event` for an upcoming event the member is already going to
- **THEN** the result says the member is already going and no guest row is added

#### Scenario: RSVP with attendance details

- **WHEN** an agent calls `rsvp_event` with `topics`
- **THEN** the call fails naming `topics`, and the member is not added

#### Scenario: Ended event

- **WHEN** an agent calls `rsvp_event` or `cancel_event_rsvp` for an event that has ended
- **THEN** the call fails and the guest list is unchanged

### Requirement: Agents edit teams and projects the member may edit

The `directory` scope SHALL offer `update_team` and `update_project` at `write`, with the same edit rights as the pages: a team lead, a team admin or a directory admin for a team; a member of the project's maintaining or a contributing team, its creator, or a directory admin for a project. `update_team` SHALL change shortDescription, longDescription, website, blog, contactMethod, the social handles (twitter, linkedin, telegram, bluesky), officeHours, moreDetails, name, dateFounded, teamSize, location, locations, fundingStage and industryTags (existing titles). Directory admins MAY also set status to ACTIVE or INACTIVE. `update_project` SHALL change only tagline, description, readMe, lookingForFunding, tags and projectLinks (https links). Both SHALL reject a call that names any other field without changing anything. Team updates SHALL leave the logo, focus areas, members and membership sources untouched. Project updates SHALL leave the logo, name, contributing teams and contributions untouched. Team updates SHALL run the normal team post-update actions and record the change against AI-enriched fields; project updates SHALL reset the project cache.

#### Scenario: Team member who is not a lead

- **WHEN** an agent calls `update_team` for a team where the member is not a lead or a team admin (and not a directory admin)
- **THEN** the call fails and the team is unchanged

#### Scenario: A field the team page does not give an agent

- **WHEN** an agent calls `update_team` with `logo` and `blog`
- **THEN** the call fails naming `logo`, and neither field is saved

#### Scenario: Partial project update

- **WHEN** an agent updates only a project's `tagline`
- **THEN** its contributing teams, contributions and focus areas are unchanged

### Requirement: Agents join and leave the member's teams and projects

The `profile` scope SHALL offer `join_team`, `leave_team`, `join_project` and `leave_project` at `write`. They SHALL change only the calling member's own team roles and project contributions, through the same service steps as the profile page's save, with the current list plus or minus one entry, so the member's other teams, roles and contributions are unchanged. There SHALL be no approval step, as in the UI. `join_team` SHALL accept an active team, an optional role and an optional `mainTeam`; it SHALL make the new role a non-lead and SHALL make it the main team when asked or when it is the member's first team. `join_project` SHALL accept a non-deleted project with optional role, description, startDate (default today) and endDate (none means current). Joining a team the member is already on, or a project with a current contribution, and leaving one the member is not on, SHALL change nothing. `leave_project` SHALL remove all of the member's contributions to that project. Each tool SHALL refuse any other argument without writing, and SHALL run the normal member post-update actions after a change.

#### Scenario: Joining a team

- **WHEN** an agent calls `join_team` for an active team the member is not on
- **THEN** the member is on the team as a non-lead, and their other teams and main team are unchanged

#### Scenario: Leaving a project

- **WHEN** an agent calls `leave_project` for one of the member's projects
- **THEN** the member's contributions to that project are removed and their other contributions are unchanged

#### Scenario: Making yourself a lead

- **WHEN** an agent calls `join_team` with `teamLead: true`
- **THEN** the call fails naming `teamLead`, and nothing changes

### Requirement: Agents manage the member's experience, follows, saved jobs and job alert

The `profile` scope SHALL also offer `list_my_experiences` and `get_my_job_alert` at `read`, and `add_experience`, `update_experience`, `delete_experience`, `follow_team`, `unfollow_team`, `save_job`, `unsave_job`, `set_job_alert` and `delete_job_alert` at `write`. Each SHALL act only on the calling member's own data, through the same service as the page. The experience tools SHALL change only experiences that belong to the member (any other uid is not found), SHALL accept only title, company, location, startDate, endDate and isCurrent, and SHALL require an end date for a role that is not current. `set_job_alert` SHALL create the member's alert or replace its filters, SHALL accept only filter values the job board currently offers (matched case-insensitively and stored in the board's spelling), and SHALL refuse an unknown value by naming it and the accepted values. Follow, save and delete calls SHALL change nothing when already in the requested state. Each tool SHALL refuse any other argument without writing.

#### Scenario: Another member's experience

- **WHEN** an agent calls `update_experience` or `delete_experience` with the uid of an experience of another member
- **THEN** the call fails as not found and the experience is unchanged

#### Scenario: Misspelt job alert filter

- **WHEN** an agent calls `set_job_alert` with a role category the board does not offer
- **THEN** the call fails naming the value and the accepted values, and no alert is saved

### Requirement: Agents change the member's email preferences and Demo Day saves

The `profile` scope SHALL also offer `get_my_email_preferences` at `read` and `update_email_preferences`, `save_demo_day_team` and `unsave_demo_day_team` at `write`. `update_email_preferences` SHALL change only the switches on Settings → Email Preferences (forum digest off/daily/weekly and its forum-activity and network-news content, the newsletter, Demo Day updates, investor invites and dealflow, the suggested candidates email), through the same services as the page, and SHALL leave every switch it is not given unchanged. It SHALL refuse investor switches without investor access, forum activity in the digest without forum access, and the suggested candidates email for a member who leads no team, and SHALL check all of these before writing anything. Turning Demo Day updates on or off SHALL add or remove the member's Demo Day event subscriber, as the page does. The Demo Day save tools SHALL take a Demo Day (slug or uid) and a team, SHALL save that team's fundraising profile in that Demo Day through the Demo Day page's engagement service, and SHALL be refused for a member who is not an enabled participant of that Demo Day.

#### Scenario: Investor switch without investor access

- **WHEN** an agent of a member without investor access calls `update_email_preferences` with `investorInvites` and `demoDayUpdates`
- **THEN** the call fails and neither setting changes

#### Scenario: Digest frequency only

- **WHEN** an agent sets `forumDigest` to `daily`
- **THEN** the digest becomes daily and its forum-activity and network-news choices are unchanged

### Requirement: Agents edit the team's fundraising and pitch profiles

The `directory` scope SHALL also offer `update_fundraising_profile` and `update_team_pitch_profile` at `write`, through the same services as the Demo Day fundraising profile and team pitch pages, which check access themselves (an enabled Demo Day FOUNDER of that team, or an admin; a team pitch participant with EDIT access, or an admin). They SHALL change only the description and the team's name, short description, website (http or https), industry tags and funding stage; tags and stage SHALL be given as LabOS titles and unknown ones refused before any write. Logo, program, one-pager and video SHALL NOT be tools. The result SHALL NOT carry the founders' contact details. Each SHALL refuse any other argument without writing.

#### Scenario: Not a founder of the team

- **WHEN** an agent calls `update_fundraising_profile` for a team the member is not a Demo Day founder of
- **THEN** the call fails as not allowed and the profile is unchanged

### Requirement: Agents handle the member's notifications, deals, guide likes and feedback

The `profile` scope SHALL also offer `list_my_notifications`, `list_deals` and `list_my_office_hours_followups` at `read`, and `mark_notification_read`, `mark_all_notifications_read`, `mark_deal_used`, `unmark_deal_used`, `report_deal_issue`, `like_guide`, `unlike_guide`, `submit_demo_day_feedback` and `submit_office_hours_feedback` at `write`. Each SHALL use the same service and checks as its LabOS route: the deals access gate for deal tools, `founder_guides.view` (or directory admin) for guide likes, and for office-hours feedback only the member's own follow-ups that are PENDING or CLOSED. Free-text fields SHALL be capped (2000 characters; 500 for each office-hours reason). Office-hours feedback SHALL take the form's reason labels only, and "Got rescheduled" SHALL need the new date. No tool here SHALL contact another person; guide comments, asks and office-hours broken-link reports, which do, SHALL NOT be tools until agent actions that reach others get the member's confirm (LAB-2903). Each SHALL refuse any other argument without writing.

#### Scenario: Someone else's office-hours follow-up

- **WHEN** an agent calls `submit_office_hours_feedback` with a follow-up the member did not create
- **THEN** the call fails as not found and no feedback is stored

### Requirement: Agents redeploy, rename and describe the member's AI Apps

The `ai_apps` scope SHALL also offer `redeploy_ai_app`, `rename_ai_app` and `update_ai_app_description` at `write`. They SHALL use the same service calls as the LabOS app page, so only the app's creator or a directory admin can use them, and SHALL require `ai_apps.write`, like the page's deploy and edit routes. `redeploy_ai_app` SHALL deploy the stored bundle with the stored secrets, SHALL take no bundle or secret values, and SHALL return the app's status and deployment id (not the status endpoint, which needs the app's deploy token); a deploy already running SHALL be refused. `rename_ai_app` SHALL take a name of 1 to 200 characters after trimming; `update_ai_app_description` SHALL take up to 4000 characters, and an empty string SHALL clear it; neither SHALL redeploy. Each SHALL refuse any other argument without writing.

#### Scenario: Someone else's app

- **WHEN** an agent of a member who did not create the app, and is not a directory admin, calls `redeploy_ai_app`
- **THEN** the call fails as not allowed and no deploy starts

### Requirement: Agents list the AI Apps the member can open

The `ai_apps` scope SHALL offer `list_ai_apps` at `read`. The tool SHALL return the production AI Apps a GET access check allows for this member. When the member has `ai_apps.read` or `ai_apps.write`, that is the open apps, the apps the member created, and the private apps on the member's production whitelist. A directory admin with that permission SHALL receive every non-deleted app. An app whose production audience includes the member SHALL be included even when the member has no AI Apps permission. Each item SHALL include `appId`, `name`, and `access` (`open` or `private`). The tool SHALL omit a deleted app and an app the member cannot open, including an open app when the member has no AI Apps permission and is not in that app's audience. The tool SHALL NOT include the app description or URL.

#### Scenario: Open and private apps the member can open

- **WHEN** a member can open one open app and one private app, and the agent calls `list_ai_apps`
- **THEN** both apps are in the list, one with `access: open` and one with `access: private`

#### Scenario: A private app the member cannot open

- **WHEN** a private app exists that the member cannot open, and the agent calls `list_ai_apps`
- **THEN** that app is not in the list

#### Scenario: The member can open no apps

- **WHEN** the member can open no apps and the agent calls `list_ai_apps`
- **THEN** the list is empty

#### Scenario: A read connection

- **WHEN** the connection has `ai_apps: read` and the agent calls `list_ai_apps`
- **THEN** the agent receives the list

#### Scenario: A member with no AI Apps permission

- **WHEN** the member has no AI Apps permission, is not in an open app's audience, and the agent calls `list_ai_apps`
- **THEN** that open app is not in the list

#### Scenario: An audience app without AI Apps permission

- **WHEN** the member has no AI Apps permission, is in an app's production audience, and the agent calls `list_ai_apps`
- **THEN** that app is in the list

### Requirement: Agents call an AI App as the member

The `ai_apps` scope SHALL offer `call_ai_app` at `read`. The tool SHALL call `https://<appId>.<AI_APPS_APP_DOMAIN><path>` as the member. It SHALL mint the app session through `McpAppSessionService` and SHALL send that session as `Authorization: Bearer`. The session SHALL stay out of the tool result, the logs and the analytics event.

A read connection SHALL allow only GET and HEAD. Any other method SHALL be refused and SHALL send no request. A write connection SHALL allow GET, HEAD, POST, PUT, PATCH and DELETE.

The tool SHALL refuse an unknown app and a member who cannot open the app, and SHALL send no request. It SHALL refuse a path that has a scheme, a host, `//` or `..`. It SHALL send a JSON body of at most 64 KB, and only on POST, PUT, PATCH and DELETE. It SHALL NOT follow redirects. It SHALL stop at 15 seconds and SHALL read at most 256 KB. When the body is cut, the result SHALL say so.

The result SHALL include the HTTP status, the content type and the body. An app status, including 404, SHALL be that result. A timeout SHALL be a normal result with a timeout message. The analytics event `mcp-ai-app-called` SHALL carry `appId`, the method class, the status class and `memberUid`.

#### Scenario: Write connection posts to the app

- **WHEN** an agent with `ai_apps: write` calls `call_ai_app` with POST `/api/standups` for an app the member can open
- **THEN** the app receives the request with a session that has `isAgent: true` and `agentAccess: write`
- **AND** the agent receives the app's status, content type and body

#### Scenario: Read connection sends DELETE

- **WHEN** an agent with `ai_apps: read` calls `call_ai_app` with DELETE
- **THEN** the tool refuses the call and sends no request

#### Scenario: The app has no /api page

- **WHEN** an agent calls `call_ai_app` with GET `/api` and the app answers 404
- **THEN** the agent receives that 404 as a normal result

#### Scenario: The app does not answer in time

- **WHEN** the app does not answer within 15 seconds
- **THEN** the tool returns a timeout message

### Requirement: Agents read the forum, post, reply, upvote, add images, and edit or delete their own posts as the member

The `forum` scope SHALL offer `search_forum_threads`, `get_forum_thread`, `list_forum_threads` and `list_forum_categories` at `read` and `start_forum_thread`, `reply_to_forum_thread`, `edit_forum_post`, `delete_forum_post`, `upvote_forum_post`, `remove_forum_post_upvote` and `upload_forum_image` at `write`. The posting tools SHALL be listed only to members with `forum.write`. Each call SHALL get a new one-time member proof with scope `forum` for the calling connection, audience `FORUM_MEMBER_PROOF_AUDIENCE`, and SHALL send it to NodeBB at `FORUM_API_URL` in `X-PL-Member-Proof` as the only credential, so NodeBB reads and posts under the member's own account and forum privileges. The read tools SHALL read from NodeBB, not from the OpenSearch `forum_thread` index, so an agent sees only what the member may read and a new thread is readable at once. A revoked connection, or one whose `forum` level does not allow the call, SHALL get no proof and SHALL NOT reach NodeBB. When either variable is unset, or the audience is not a live key, the tools SHALL refuse with "Agents cannot use the forum on this LabOS environment yet." without calling NodeBB. A NodeBB refusal SHALL reach the agent in NodeBB's words; a NodeBB 5xx, timeout or network failure SHALL tell the agent to try again later. `search_forum_threads` SHALL return one row per thread, best match first, leaving out deleted posts and threads. `get_forum_thread` SHALL take a numeric thread id and return the thread with its non-deleted posts as plain text, oldest first, one NodeBB page at most, with `truncated` set when the thread has more. Its `replyCount` SHALL leave out the deleted posts on that page, since NodeBB's post count keeps soft-deleted posts. A deleted thread SHALL be not found, even when NodeBB sends it to a member who may view deleted threads. `list_forum_threads` SHALL take a category id and an optional page and sort (`recently_created` by default, or `recently_replied`, `most_posts`, `most_votes`, `most_views`), SHALL return that one NodeBB page of the category's non-deleted threads with `page`, `pageCount` and `threadCount`, each with its opening post's `mainPid` and a snippet of its latest reply, or of its opening post when it has none (a failed read of that post leaves the snippet empty), and SHALL refuse a category id that is not a positive integer without calling NodeBB. `list_forum_categories` SHALL return only real, enabled categories (no links, no `uncategorized`). A post SHALL return its ids and its LabOS forum URL. `edit_forum_post` SHALL replace a post's content, and a thread's title when given for its opening post; `delete_forum_post` SHALL soft-delete a post through NodeBB (`DELETE /api/v3/posts/:pid/state`, restorable by moderators, never a purge). Both SHALL work only on the member's own posts, which NodeBB enforces for member-proof requests even when the member moderates the forum, and SHALL refuse a post id that is not a positive integer without calling NodeBB. Agents SHALL NOT restore or purge posts. `upvote_forum_post` SHALL upvote a post as the member through NodeBB (`PUT /api/v3/posts/:pid/vote` with `delta: 1`, the forum page's Like), and `remove_forum_post_upvote` SHALL take the member's vote back (`DELETE /api/v3/posts/:pid/vote`); both SHALL refuse a post id that is not a positive integer without calling NodeBB. NodeBB's own vote rules SHALL apply, including no vote on the member's own post. Agents SHALL NOT downvote: NodeBB refuses a member-proof vote with any `delta` other than a positive one before the proof is redeemed. `upload_forum_image` SHALL store an image the way the forum editor does (`ImagesService.upload`, the storage behind `POST /v1/images`; NodeBB is not called) and SHALL return its `url` and Markdown `![alt](url)` for the agent to put in a post. It SHALL take exactly one of `imageUrl`, a public https URL that LabOS downloads and keeps its own copy of (at most 5 MB), or `data`, the image as base64 (at most 2 MB). It SHALL accept only JPEG, PNG, WebP and GIF, decided from the file's bytes rather than any type the agent gives. It SHALL refuse a URL that is not https, has a port or an IP-literal host, is localhost, or resolves to any non-public address, and SHALL check every redirect the same way. Alt text SHALL NOT be able to break out of the Markdown image.

#### Scenario: Read a thread just posted

- **WHEN** an agent with `forum: read` calls `get_forum_thread` with the `tid` of a thread posted a moment ago
- **THEN** LabOS issues a forum proof for that connection, NodeBB returns the thread as the member sees it, and the agent gets its posts as plain text

#### Scenario: Reply in a thread

- **WHEN** an agent with `forum: write` calls `reply_to_forum_thread` with a `tid` and content
- **THEN** LabOS issues a forum proof for that connection, NodeBB posts the reply as the member, and the agent gets the reply's `pid` and thread URL

#### Scenario: Browse a category

- **WHEN** an agent with `forum: read` calls `list_forum_threads` with a `cid` from `list_forum_categories`
- **THEN** NodeBB returns the first page of that category as the member sees it, newest first, and the agent gets one row per thread with `page`, `pageCount` and `threadCount`

#### Scenario: Edit or delete someone else's post

- **WHEN** an agent with `forum: write` calls `edit_forum_post` or `delete_forum_post` with the `pid` of another member's post
- **THEN** NodeBB refuses with 403 "Agents can only edit or delete the member's own posts" and the post is unchanged

#### Scenario: Upvote a post and take it back

- **WHEN** an agent with `forum: write` calls `upvote_forum_post` with the `pid` of another member's post, then `remove_forum_post_upvote` with the same `pid`
- **THEN** NodeBB records the member's upvote and the post shows as liked by the member on the forum page; after the second call the upvote is gone

#### Scenario: Upvote the member's own post

- **WHEN** an agent calls `upvote_forum_post` with the `pid` of the member's own post
- **THEN** NodeBB refuses with "You cannot vote on your own post" and the agent gets that reason

#### Scenario: Post a thread with an image from a URL

- **WHEN** an agent with `forum: write` calls `upload_forum_image` with the `imageUrl` of a public PNG, then `start_forum_thread` with the returned `markdown` in its content
- **THEN** LabOS stores its own copy of the image, and the thread shows the image on the forum page

#### Scenario: Image URL on an internal address

- **WHEN** an agent calls `upload_forum_image` with an `imageUrl` whose host resolves to a private or link-local address, directly or after a redirect
- **THEN** the call is refused as not a public https URL, and nothing is downloaded from that address

#### Scenario: Read a thread after a delete

- **WHEN** an agent deletes one of two replies in a thread with `delete_forum_post` and then calls `get_forum_thread` for that thread
- **THEN** the thread shows the remaining reply and `replyCount` 1; after its opening post is deleted from a thread with no replies, `get_forum_thread` answers that the thread is not found

#### Scenario: Member has no forum account

- **WHEN** NodeBB answers 403 "No forum account for this member; sign in to the forum once first"
- **THEN** the agent gets that message and nothing is posted

#### Scenario: Environment not set up

- **WHEN** `FORUM_MEMBER_PROOF_AUDIENCE` is unset
- **THEN** `start_forum_thread` and `search_forum_threads` refuse with "Agents cannot use the forum on this LabOS environment yet." and no proof is issued

### Requirement: Each MCP call type has a limit per member

Each MCP tool SHALL belong to one call type: `read`, `contact_read`, `write` or `forum_post`. `get_member`, `get_team`, `get_project` and `get_event` SHALL be `contact_read`. Other reads and `whoami` SHALL be `read`. Write tools SHALL be `write`. A forum post SHALL count as `forum_post`: a Forum member proof with write access that an agent requests for itself, and a call to `start_forum_thread` or `reply_to_forum_thread`. The proofs the MCP forum tools mint for their own calls SHALL NOT count, since each tool call is already counted by its call type; other forum writes (edit, delete, upvote, image upload) SHALL be `write`. The limit numbers, the 80% warning ratio and the PL infra multiplier SHALL live in one config. The first numbers are drafts.

Each call type SHALL have one limit per member, shared by every tool of that type and by every pod. A `contact_read` SHALL count each member in the response who has an email, Telegram, or LinkedIn value. The same member SHALL count once. A contact-read response with more such members than remain SHALL be refused and SHALL return none of those contact details. A call over the limit SHALL be refused, SHALL NOT run, and SHALL NOT create an access request. The refusal SHALL name the call type, the amount used, the limit and the reset time, and SHALL tell the agent to inform the member and point them to Settings → MCP connections. When usage reaches 80% of a limit, the tool result SHALL include that warning once in the window. If the limit store is unavailable, `contact_read`, `write` and `forum_post` SHALL be refused. `read` SHALL be allowed.

#### Scenario: Writes share one limit

- **WHEN** a member's agent uses the write limit on `post_team_news` and then calls `update_my_profile`
- **THEN** the second call counts against the same write limit

#### Scenario: At the limit

- **WHEN** a call would pass the member's contact read limit
- **THEN** the call is refused, the tool does not run, and the message names the limit, the reset time and Settings

#### Scenario: Near the limit

- **WHEN** a call reaches 80% of a limit and a later call in the same window stays under the limit
- **THEN** only the first of those calls includes the warning

#### Scenario: Store down

- **WHEN** the limit store cannot be read
- **THEN** a write, a contact read and a forum post are refused, and a read is allowed

### Requirement: PL infra members have higher limits

A member assigned the PL infra policy SHALL get 5 times the standard limit for each call type. Any other member SHALL get the standard limit.

#### Scenario: PL infra tier

- **WHEN** a PL infra member's agent passes the standard contact read limit
- **THEN** the call is still allowed, up to 5 times that limit

### Requirement: Directory admins can override one member's limit

A directory admin SHALL set, change and remove a limit for one member and one call type, with an optional end date, through `/v1/admin/mcp/limits`. The route SHALL accept the same LabOS session as Settings and SHALL require `directory.admin.full`. A signed-in member without that permission SHALL get 403. After the end date the tier limit SHALL apply again. Each change SHALL be stored with the admin and the time. Admins SHALL be able to read a member's usage, members limited in the last 7 days, and the active overrides.

#### Scenario: Override end date

- **WHEN** an admin sets a write limit that ends in the current window
- **THEN** the custom limit applies until that time, and the tier limit applies after it

### Requirement: Members can read their MCP limits

`GET /v1/mcp/limits` SHALL return each call type with the amount used, the limit, the reset time, any active override, and whether the limit was hit in the last 7 days.

#### Scenario: Member reads limits

- **WHEN** the member opens their MCP limits
- **THEN** each call type shows usage, the limit, the reset time and any override

### Requirement: Each MCP tool call sends its own event
Each MCP tool call SHALL send a PostHog event named `mcp-<tool name with dashes>-called`, with `result` `ok`, `error` (plus `errorKind`) or `refused` (plus `reason`), `callType`, and `toolName`, `memberUid`, `authorizationUid`, `clientName`, `scope` and `operation`. When a limit check runs, the event SHALL also send `limitResult` of `allowed`, `warned` or `limited`. Search and list tools SHALL add the query text, at most 200 characters, and filters. Write tools SHALL send only ids, field names and counts. `mcp-tool-invoked` SHALL still be sent. A forum post counted through a member proof SHALL send `mcp-forum-post-called` with `callType` `forum_post`.

#### Scenario: Search call
- **GIVEN** a connected agent
- **WHEN** it calls `search_members` with a query
- **THEN** PostHog gets `mcp-search-members-called` with `result: ok`, the query and `resultCount`

#### Scenario: Write call sends no text
- **WHEN** an agent calls `post_team_news` with a title and body
- **THEN** `mcp-post-team-news-called` has the team uid and the news uid, and no title or body text

#### Scenario: Tool throws
- **WHEN** a tool call throws
- **THEN** its per-tool event has `result: error` and `errorKind`, and no error message

#### Scenario: Every tool has an event
- **WHEN** a tool is in the registry, or is `whoami`
- **THEN** it has one per-tool event name and one property builder

#### Scenario: Database provider still reaches PostHog
- **GIVEN** `ANALYTICS_PROVIDER` is `db` and PostHog is configured
- **WHEN** an agent calls `search_members`
- **THEN** PostHog gets `mcp-search-members-called` and `mcp-tool-invoked`

### Requirement: Agents can do the remaining member actions

The connected agent SHALL be able to do the member actions LabOS allows by hand, except sign-in, email change, editing or deleting other members' forum posts, file uploads, deal redeem codes, AI-app deploy keys, and team delete (a directory admin deletes a team on its page). Each action SHALL be its own tool, SHALL call the same service as the page, and SHALL use that page's permission check. A call that names a field the tool does not accept SHALL change nothing.

The `profile` scope SHALL offer investor profile, privacy, role on a team the member already belongs to, an existing project contribution, the profile role label, photo delete, recommendation notification settings, job apply and interest, guide comments, office hours, Demo Day and pitch actions that are not file uploads, deal submit and request, support, notification delete, and roadmap create, edit, pin and unpin when the member has that roadmap permission.

The `directory` scope SHALL offer team fund profile, membership sources (directory admins only), community tags, roster edits (by the role rules of `team-roles`), team create, enrichment review, and project create and delete. The directory scope SHALL NOT offer a tool that creates, updates, closes, or deletes an ask.

The `events` scope SHALL offer event submit, an update of the member's own RSVP details, and a presence request.

The `news` scope SHALL offer upvote and remove upvote.

The `ai_apps` scope SHALL offer delete, deployment delete, access, public paths, and feedback submit. It SHALL NOT accept a bundle, a secret, or a deploy key.

The `investors` scope SHALL offer warm-intro regenerate, list membership, pathfinder correction and crosswalk resolve, clear refer, and sourced-founder review, each behind the same edit permission as that page.

#### Scenario: Investor profile

- **WHEN** an agent calls `update_my_investor_profile` with `investmentFocus`
- **THEN** the member's investor profile saves that focus and no other member is changed

#### Scenario: Fund profile by a member who is not a lead

- **WHEN** an agent calls `update_team_fund_profile` for a team the member does not lead or administer
- **THEN** the call fails and `isFund` is unchanged

#### Scenario: Membership sources

- **WHEN** an agent who is not a directory admin calls `update_team_membership_sources`
- **THEN** the call fails and the team's sources are unchanged

#### Scenario: No team delete

- **WHEN** an agent with `directory: write`, for a directory admin too, lists tools or calls `delete_team`
- **THEN** no `delete_team` tool is listed, the call is refused as an unknown tool, and the team is unchanged

### Requirement: get_member returns only the contacts the member page shows

`get_member` SHALL return the contact fields (`email`, `githubHandler`, `discordHandler`, `telegramHandler`, `telegramUid`, `twitterHandler`, `linkedinHandler`, `blueskyHandler`, `linkedinProfile`) with the same rule as AI search's `getMembers` (LAB-3477): all for the connected member's own profile and for a directory admin, none without `member.contacts.read`, and otherwise each field only when the member's saved privacy settings turn its `show*` key on (a missing key hides it; no saved settings show all). A hidden field SHALL be `null`. `telegramUid` follows Telegram and `linkedinProfile` follows LinkedIn. A hidden field does not count toward the `contact_read` limit.

#### Scenario: The member hides their email

- **GIVEN** a member with `showEmail: false`
- **WHEN** another member's agent calls `get_member` for them
- **THEN** `email` is `null`
