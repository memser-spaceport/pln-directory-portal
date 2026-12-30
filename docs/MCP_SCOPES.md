# MCP scopes (LAB-2995)

What an agent connected to LabOS over MCP may list and call. The rules are in `openspec/specs/mcp-scopes/spec.md`; this
page is the working map.

## Registry

`apps/web-api/src/mcp/mcp-scopes.registry.ts` is the reviewed allowlist. Every tool has one scope and one level (`read`
or `write`). A tool missing from it is never listed or callable (`whoami` aside), and a spec fails when a catalog tool
has no entry. Adding a tool to MCP means adding it there.

| Scope | Label | Tools | Write tools |
| --- | --- | --- | --- |
| `search` | Search | `search_members`, `search_teams`, `search_projects`, `search_events` | none |
| `forum` | Forum | `search_forum_threads`, `get_forum_thread`, `list_forum_categories` | `start_forum_thread`, `reply_to_forum_thread` (as the member through NodeBB with a one-time member proof; needs `FORUM_API_URL` and `FORUM_MEMBER_PROOF_AUDIENCE`; no edit or delete) |
| `news` | News feed | `list_news` (feed `latest` = Home → Latest, `for_you` = one latest story per For You team, falls back to latest; `teamUid` = one team), `get_news_item` | `post_team_news` (team members / admins; duplicate link rejected), `upvote_team_news`, `remove_team_news_upvote` |
| `directory` | Members, teams and projects | `get_member`, `get_team`, `get_project`, `list_portfolio_teams` | `update_team` (text, name, year founded, size, locations, funding stage, industry tags; status for admins; no logo), `update_team_fund_profile` (lead, team admin or directory admin; others are refused), `update_team_membership_sources` (directory admin only), `update_team_communities` (directory admin only), `update_team_roster`, `create_team`, `review_team_enrichment`, `create_project`, `delete_project`, hiring-lead match criteria and applicant review, `update_fundraising_profile`, `update_team_pitch_profile` |
| `events` | Events | `get_event` | `rsvp_event`, `cancel_event_rsvp`, `update_my_event_rsvp`, `submit_event`, `request_event_presence` |
| `investors` | Investors and warm intros | master-profile and warm-intro reads | `submit_warm_path_feedback`, `submit_warm_path_note`, `clear_warm_path_refer`, `update_master_profile`, `update_connection_edge`, `update_warm_path`, `regenerate_warm_intro`, investor list add and remove, pathfinder correction and crosswalk resolve, `review_sourced_founder` |
| `profile` | Your profile | `get_my_profile`, `list_my_experiences`, `get_my_job_alert`, `get_my_email_preferences`, `list_my_notifications`, `list_deals`, `list_my_office_hours_followups`, `list_my_job_applications`, `list_my_job_interests` | `update_my_profile` (bio, moreDetails, social handles including bluesky, officeHours, openToWork, jobSearchStatus, skills, name, currentCompany, teamOrProjectURL, plnFriend, plnStartDate, city, region, country; not email); `update_my_investor_profile`; `update_my_privacy`; `update_my_team_membership`; `update_my_project_contribution`; `update_my_self_role`; `delete_my_image`; `update_notification_settings`; join/leave team and project; experiences; follow; saved jobs; job alert; email preferences; Demo Day save; notifications; deals used/report (no redeem); `submit_deal`; `request_deal`; guide likes and comments; office hours request, close and broken-link report; Demo Day and pitch confidentiality, apply and express interest; jobs apply, interest and refer; support; roadmap create, edit, pin and unpin when the member has that permission |
| `ai_apps` | AI Apps | `list_my_ai_apps`, `list_ai_app_feedback`, `list_ai_apps` (apps this member can open: appId, name, open or private), `call_ai_app` (calls the app as the member: GET and HEAD at read; POST, PUT, PATCH and DELETE when the connection is write) | `update_ai_app_feedback_status`; `submit_ai_app_feedback`; `redeploy_ai_app` (stored bundle + stored secrets), `rename_ai_app`, `update_ai_app_description`, `delete_ai_app`, `delete_ai_app_deployment`, `update_ai_app_access`, `update_ai_app_public_paths` (app creator or directory admin, `ai_apps.write`). No deploy keys |

Member RBAC still applies on top (investor DB tools need `investor_db.view` / `.edit`, forum tools `forum.read`, forum posting tools `forum.write`).

## Levels

- **Per connection.** `McpAuthorization.scopeLevels` holds `{ [scope]: 'none' | 'read' | 'write' }`. A scope with no
  key is `read`. Consent stores `read` for every scope (or `none` where admins set `none`); `allowChanges` is ignored.
  Write is turned on later in Settings → MCP connections (`PATCH /v1/mcp/authorizations/:uid/scopes`).
- **Admin caps.** `McpScopeSetting` holds a maximum per scope for everyone; no row means not capped. Read and set with
  `GET` / `PUT /v1/admin/mcp/scopes` (`AdminAuthGuard`, body `{ scopes: { [scope]: level } }`). There is no admin UI yet.
- **Effective level** = the lower of the stored level, the admin cap, and what the scope's tools allow. Read on every
  MCP request, so a change applies to the next call without reconnecting. Lowering a cap does not rewrite stored levels.
- **AI-app sessions and member proofs** take `agentAccess` / `access` from the effective `ai_apps` level. `call_ai_app` mints that session on the server and sends it to the app. The agent does not see the session.

## What the agent sees

| Situation | `tools/list` | A call |
| --- | --- | --- |
| Effective level covers the tool | listed | runs |
| Write tool, connection at `read`, member may raise to `write` | listed, description starts `[Needs write access: …]` | `isError`: "This needs write access to <Label> for this connection. Ask the member to allow it in LabOS: <WEB_UI_BASE_URL>/settings/mcp?request=<uid>" |
| Connection set the scope to `none` | hidden | same refusal, "read access" (or "write access" for a write tool) |
| Admin cap below the tool's level | hidden | `isError`: "<Label> is turned off by LabOS admins." (write tools: "Changes in <Label> are turned off…"), no link |
| Scope settings can't be read | only `whoami` | `isError`: "LabOS couldn't check this connection's permissions. Try again later." |

A hidden tool is registered on the per-request server only when the request's JSON-RPC body names it in `tools/call`,
so it never appears in `tools/list`. Every refusal except the last sends PostHog `mcp-tool-refused` (`toolName`,
`scope`, `reason`: `needs_write`, `scope_none`, `admin_off`). Level saves send `mcp-scope-levels-updated`; admin changes
`mcp-admin-scope-updated`.

## Analytics: one event per tool (LAB-3050)

Every MCP tool call sends a server-side PostHog event named `mcp-<tool name with dashes>-called`
(`apps/web-api/src/mcp/mcp-analytics.ts`): when the tool runs (`result: ok`), when it throws (`result: error`, with
`errorKind`, the exception class name), and when it is refused (`result: refused`, with `reason`: `needs_write`,
`scope_none`, `admin_off`, `rate_limited` or `unavailable`). `mcp-tool-invoked` and `mcp-tool-refused` are still sent
as before, beside it. When `ANALYTICS_PROVIDER` is not `posthog`, these events are still sent to PostHog if `POSTHOG_API_KEY` and `POSTHOG_HOST` are set.
`mcp-tool-refused` are still sent as before, beside it.

Every per-tool event has `toolName`, `memberUid`, `authorizationUid` (the connection), `clientName`, `scope` (from the
registry; `unscoped` for `whoami`), `operation` (`read` or `write`), `result` and `callType`. When a limit check runs
it also has `limitResult` (`allowed`, `warned` or `limited`). A refused event has no argument properties. Search and list tools add their query text as `query`, trimmed to 200 characters (investor DB searches
excepted: their text is a person's name or email). Write tools send item ids, field names and counts, never values:
no message text, body, note, email, Telegram or LinkedIn value reaches an event. `MCP_TOOL_PROPERTY_BUILDERS` has
one entry per tool; a spec fails when a registry tool has none, so a new tool needs one.

| Event | Sent when | Properties beside the common ones (ok and error) |
| --- | --- | --- |
| `mcp-whoami-called` | an agent calls `whoami` | none |
| `mcp-search-members-called` | an agent calls `search_members` | `query`, `limit`, `resultCount` |
| `mcp-search-teams-called` | an agent calls `search_teams` | `query`, `limit`, `resultCount` |
| `mcp-search-projects-called` | an agent calls `search_projects` | `query`, `limit`, `resultCount` |
| `mcp-search-events-called` | an agent calls `search_events` | `query`, `limit`, `resultCount` |
| `mcp-search-forum-threads-called` | an agent calls `search_forum_threads` | `query`, `limit`, `resultCount` |
| `mcp-get-forum-thread-called` | an agent calls `get_forum_thread` | `uid` |
| `mcp-list-forum-categories-called` | an agent calls `list_forum_categories` | `resultCount` |
| `mcp-start-forum-thread-called` | an agent calls `start_forum_thread` | `cid`, `tid`, `tagCount` |
| `mcp-reply-to-forum-thread-called` | an agent calls `reply_to_forum_thread` | `tid`, `pid`, `toPid` |
| `mcp-list-news-called` | an agent calls `list_news` | `query`, `feed`, `teamUid`, `limit`, `page`, `resultCount`, `hasMore` |
| `mcp-get-news-item-called` | an agent calls `get_news_item` | `uid` |
| `mcp-post-team-news-called` | an agent calls `post_team_news` | `teamUid`, `newsUid`, `hasBody` |
| `mcp-get-member-called` | an agent calls `get_member` | `uid` |
| `mcp-get-team-called` | an agent calls `get_team` | `uid` |
| `mcp-get-project-called` | an agent calls `get_project` | `uid` |
| `mcp-list-portfolio-teams-called` | an agent calls `list_portfolio_teams` | `query`, `hasQuery`, `island`, `limit`, `offset`, `resultCount`, `total` |
| `mcp-update-team-called` | an agent calls `update_team` | `teamUid`, `fields`, `fieldCount` |
| `mcp-update-project-called` | an agent calls `update_project` | `projectUid`, `fields`, `fieldCount` |
| `mcp-update-fundraising-profile-called` | an agent calls `update_fundraising_profile` | `demoDay`, `teamUid`, `fields`, `fieldCount` |
| `mcp-update-team-pitch-profile-called` | an agent calls `update_team_pitch_profile` | `pitch`, `fields`, `fieldCount` |
| `mcp-get-event-called` | an agent calls `get_event` | `uid` |
| `mcp-rsvp-event-called` | an agent calls `rsvp_event` | `eventUid`, `teamUid`, `alreadyGoing` |
| `mcp-cancel-event-rsvp-called` | an agent calls `cancel_event_rsvp` | `eventUid`, `wasGoing` |
| `mcp-search-master-profiles-called` | an agent calls `search_master_profiles` | `type`, `limit`, `offset`, `resultCount` (no name or email) |
| `mcp-get-master-profile-called` | an agent calls `get_master_profile` | `uid` |
| `mcp-search-warm-intro-investors-called` | an agent calls `search_warm_intro_investors` | `limit`, `offset`, `resultCount`, `total` (no search text) |
| `mcp-get-warm-intro-investor-called` | an agent calls `get_warm_intro_investor` | `profileUid`, `pathCount` |
| `mcp-get-warm-path-feedback-called` | an agent calls `get_warm_path_feedback` | `warmPathUid`, `connectorProfileUid`, `hasNote` |
| `mcp-get-warm-path-note-called` | an agent calls `get_warm_path_note` | `warmPathUid`, `connectorProfileUid`, `hasNote` |
| `mcp-submit-warm-path-feedback-called` | an agent calls `submit_warm_path_feedback` | `warmPathUid`, `connectorProfileUid`, `isClear` |
| `mcp-submit-warm-path-note-called` | an agent calls `submit_warm_path_note` | `warmPathUid`, `connectorProfileUid`, `isClear` |
| `mcp-update-master-profile-called` | an agent calls `update_master_profile` | `uid`, `fieldCount` |
| `mcp-update-connection-edge-called` | an agent calls `update_connection_edge` | `uid`, `fieldCount` |
| `mcp-update-warm-path-called` | an agent calls `update_warm_path` | `uid`, `fieldCount` |
| `mcp-get-my-profile-called` | an agent calls `get_my_profile` | none |
| `mcp-update-my-profile-called` | an agent calls `update_my_profile` | `fields`, `fieldCount` |
| `mcp-join-team-called` | an agent calls `join_team` | `teamUid`, `mainTeam`, `hasRole` |
| `mcp-leave-team-called` | an agent calls `leave_team` | `teamUid` |
| `mcp-join-project-called` | an agent calls `join_project` | `projectUid`, `fields`, `fieldCount` |
| `mcp-leave-project-called` | an agent calls `leave_project` | `projectUid` |
| `mcp-list-my-experiences-called` | an agent calls `list_my_experiences` | `resultCount` |
| `mcp-add-experience-called` | an agent calls `add_experience` | `experienceUid`, `fields`, `fieldCount` |
| `mcp-update-experience-called` | an agent calls `update_experience` | `experienceUid`, `fields`, `fieldCount` |
| `mcp-delete-experience-called` | an agent calls `delete_experience` | `experienceUid` |
| `mcp-follow-team-called` | an agent calls `follow_team` | `teamUid` |
| `mcp-unfollow-team-called` | an agent calls `unfollow_team` | `teamUid` |
| `mcp-save-job-called` | an agent calls `save_job` | `jobUid` |
| `mcp-unsave-job-called` | an agent calls `unsave_job` | `jobUid` |
| `mcp-get-my-job-alert-called` | an agent calls `get_my_job_alert` | none |
| `mcp-set-job-alert-called` | an agent calls `set_job_alert` | `fields`, `fieldCount` |
| `mcp-delete-job-alert-called` | an agent calls `delete_job_alert` | none |
| `mcp-get-my-email-preferences-called` | an agent calls `get_my_email_preferences` | none |
| `mcp-update-email-preferences-called` | an agent calls `update_email_preferences` | `fields`, `fieldCount` |
| `mcp-save-demo-day-team-called` | an agent calls `save_demo_day_team` | `demoDay`, `teamUid` |
| `mcp-unsave-demo-day-team-called` | an agent calls `unsave_demo_day_team` | `demoDay`, `teamUid` |
| `mcp-list-my-notifications-called` | an agent calls `list_my_notifications` | `unreadOnly`, `resultCount`, `unreadCount` |
| `mcp-mark-notification-read-called` | an agent calls `mark_notification_read` | `notificationUid` |
| `mcp-mark-all-notifications-read-called` | an agent calls `mark_all_notifications_read` | none |
| `mcp-list-deals-called` | an agent calls `list_deals` | `category`, `resultCount` |
| `mcp-mark-deal-used-called` | an agent calls `mark_deal_used` | `dealUid` |
| `mcp-unmark-deal-used-called` | an agent calls `unmark_deal_used` | `dealUid` |
| `mcp-report-deal-issue-called` | an agent calls `report_deal_issue` | `dealUid`, `issueUid` |
| `mcp-like-guide-called` | an agent calls `like_guide` | `guide` |
| `mcp-unlike-guide-called` | an agent calls `unlike_guide` | `guide` |
| `mcp-submit-demo-day-feedback-called` | an agent calls `submit_demo_day_feedback` | `demoDay`, `rating`, `issueCount`, `fields`, `fieldCount` |
| `mcp-list-my-office-hours-followups-called` | an agent calls `list_my_office_hours_followups` | `resultCount` |
| `mcp-submit-office-hours-feedback-called` | an agent calls `submit_office_hours_feedback` | `followUpUid`, `happened`, `rating`, `reasonCount`, `hasOtherReasons` |
| `mcp-update-my-investor-profile-called` | an agent calls `update_my_investor_profile` | `fields`, `fieldCount` |
| `mcp-update-my-privacy-called` | an agent calls `update_my_privacy` | `fields`, `fieldCount` |
| `mcp-update-my-team-membership-called` | an agent calls `update_my_team_membership` | `teamUid`, `fields`, `fieldCount` |
| `mcp-update-my-project-contribution-called` | an agent calls `update_my_project_contribution` | `projectUid`, `fields`, `fieldCount` |
| `mcp-update-my-self-role-called` | an agent calls `update_my_self_role` | none |
| `mcp-delete-my-image-called` | an agent calls `delete_my_image` | none |
| `mcp-update-notification-settings-called` | an agent calls `update_notification_settings` | `fields`, `fieldCount` |
| `mcp-list-my-job-applications-called` | an agent calls `list_my_job_applications` | `resultCount` |
| `mcp-list-my-job-interests-called` | an agent calls `list_my_job_interests` | `resultCount` |
| `mcp-apply-to-job-called` | an agent calls `apply_to_job` | `jobUid` |
| `mcp-mark-job-interest-called` | an agent calls `mark_job_interest` | `jobUid` |
| `mcp-remove-job-interest-called` | an agent calls `remove_job_interest` | `jobUid` |
| `mcp-mark-team-hiring-interest-called` | an agent calls `mark_team_hiring_interest` | `teamUid` |
| `mcp-refer-job-called` | an agent calls `refer_job` | `jobUid` |
| `mcp-create-guide-comment-called` | an agent calls `create_guide_comment` | `guideUid` |
| `mcp-reply-guide-comment-called` | an agent calls `reply_guide_comment` | `guideUid`, `parentUid` |
| `mcp-update-guide-comment-called` | an agent calls `update_guide_comment` | `commentUid` |
| `mcp-delete-guide-comment-called` | an agent calls `delete_guide_comment` | `commentUid` |
| `mcp-like-guide-comment-called` | an agent calls `like_guide_comment` | `commentUid` |
| `mcp-unlike-guide-comment-called` | an agent calls `unlike_guide_comment` | `commentUid` |
| `mcp-request-guide-called` | an agent calls `request_guide` | `guideUid` |
| `mcp-request-office-hours-called` | an agent calls `request_office_hours` | `memberUid` |
| `mcp-close-office-hours-followup-called` | an agent calls `close_office_hours_followup` | `followUpUid` |
| `mcp-report-broken-office-hours-called` | an agent calls `report_broken_office_hours` | `memberUid` |
| `mcp-accept-demo-day-confidentiality-called` | an agent calls `accept_demo_day_confidentiality` | `demoDay` |
| `mcp-apply-to-demo-day-called` | an agent calls `apply_to_demo_day` | `demoDay` |
| `mcp-express-demo-day-interest-called` | an agent calls `express_demo_day_interest` | `demoDay`, `teamFundraisingProfileUid` |
| `mcp-accept-pitch-confidentiality-called` | an agent calls `accept_pitch_confidentiality` | `pitch` |
| `mcp-express-pitch-interest-called` | an agent calls `express_pitch_interest` | `pitch` |
| `mcp-submit-deal-called` | an agent calls `submit_deal` | none |
| `mcp-request-deal-called` | an agent calls `request_deal` | `dealUid` |
| `mcp-request-spv-access-called` | an agent calls `request_spv_access` | `slug` |
| `mcp-contact-support-called` | an agent calls `contact_support` | none |
| `mcp-delete-notification-called` | an agent calls `delete_notification` | `notificationUid` |
| `mcp-create-roadmap-item-called` | an agent calls `create_roadmap_item` | none |
| `mcp-update-roadmap-item-called` | an agent calls `update_roadmap_item` | `itemUid` |
| `mcp-pin-roadmap-item-called` | an agent calls `pin_roadmap_item` | `itemUid` |
| `mcp-unpin-roadmap-item-called` | an agent calls `unpin_roadmap_item` | `itemUid` |
| `mcp-update-team-fund-profile-called` | an agent calls `update_team_fund_profile` | `teamUid`, `fields`, `fieldCount` |
| `mcp-update-team-membership-sources-called` | an agent calls `update_team_membership_sources` | `teamUid` |
| `mcp-update-team-communities-called` | an agent calls `update_team_communities` | `teamUid` |
| `mcp-update-team-roster-called` | an agent calls `update_team_roster` | `teamUid`, `memberUid` |
| `mcp-create-team-called` | an agent calls `create_team` | none |
| `mcp-review-team-enrichment-called` | an agent calls `review_team_enrichment` | `teamUid` |
| `mcp-create-project-called` | an agent calls `create_project` | `maintainingTeamUid` |
| `mcp-delete-project-called` | an agent calls `delete_project` | `projectUid` |
| `mcp-set-job-match-criteria-called` | an agent calls `set_job_match_criteria` | `roleUid` |
| `mcp-contact-suggested-candidate-called` | an agent calls `contact_suggested_candidate` | `roleUid`, `memberUid` |
| `mcp-mark-applicant-reviewed-called` | an agent calls `mark_applicant_reviewed` | `uid` |
| `mcp-mark-applicant-seen-called` | an agent calls `mark_applicant_seen` | `uid` |
| `mcp-submit-event-called` | an agent calls `submit_event` | none |
| `mcp-update-my-event-rsvp-called` | an agent calls `update_my_event_rsvp` | `eventUid`, `fields`, `fieldCount` |
| `mcp-request-event-presence-called` | an agent calls `request_event_presence` | none |
| `mcp-upvote-team-news-called` | an agent calls `upvote_team_news` | `newsUid` |
| `mcp-remove-team-news-upvote-called` | an agent calls `remove_team_news_upvote` | `newsUid` |
| `mcp-ai-app-called` | an agent calls an AI App through `call_ai_app` | `appId`, `methodClass`, `statusClass`, `memberUid` |
| `mcp-list-my-ai-apps-called` | an agent calls `list_my_ai_apps` | `resultCount` |
| `mcp-list-ai-apps-called` | an agent calls `list_ai_apps` | `resultCount` |
| `mcp-list-ai-app-feedback-called` | an agent calls `list_ai_app_feedback` | `appUid`, `status`, `limit`, `offset`, `resultCount`, `total` |
| `mcp-update-ai-app-feedback-status-called` | an agent calls `update_ai_app_feedback_status` | `appUid`, `feedbackUid`, `status`, `hasNote` |
| `mcp-redeploy-ai-app-called` | an agent calls `redeploy_ai_app` | `appUid`, `deploymentId` |
| `mcp-rename-ai-app-called` | an agent calls `rename_ai_app` | `appUid`, `fields`, `fieldCount` |
| `mcp-update-ai-app-description-called` | an agent calls `update_ai_app_description` | `appUid`, `fields`, `fieldCount` |
| `mcp-delete-ai-app-called` | an agent calls `delete_ai_app` | `appUid` |
| `mcp-delete-ai-app-deployment-called` | an agent calls `delete_ai_app_deployment` | `appUid` |
| `mcp-update-ai-app-access-called` | an agent calls `update_ai_app_access` | `appUid`, `fields`, `fieldCount` |
| `mcp-update-ai-app-public-paths-called` | an agent calls `update_ai_app_public_paths` | `appUid` |
| `mcp-submit-ai-app-feedback-called` | an agent calls `submit_ai_app_feedback` | `appUid` |
| `mcp-regenerate-warm-intro-called` | an agent calls `regenerate_warm_intro` | `profileUid` |
| `mcp-add-investor-to-list-called` | an agent calls `add_investor_to_list` | `investorId` |
| `mcp-remove-investor-from-list-called` | an agent calls `remove_investor_from_list` | `investorId` |
| `mcp-submit-pathfinder-correction-called` | an agent calls `submit_pathfinder_correction` | none |
| `mcp-resolve-pathfinder-crosswalk-called` | an agent calls `resolve_pathfinder_crosswalk` | none |
| `mcp-clear-warm-path-refer-called` | an agent calls `clear_warm_path_refer` | `warmPathUid`, `connectorProfileUid` |
| `mcp-review-sourced-founder-called` | an agent calls `review_sourced_founder` | `founderId` |

## Access requests

Each member-fixable refusal (`needs_write`, `scope_none`) creates an `McpAccessRequest` or reuses the open one for the
same connection and scope from the last 24 hours (a write refusal raises a read request to write). The refusal links to
`/settings/mcp?request=<uid>`. If the request can't be stored, the refusal still goes out with the plain link.
`admin_off` refusals get no request.

- `GET /v1/mcp/access-requests/:uid` (member guards, `mcp.connect`) returns
  `{ uid, authorizationUid, scope, level, toolName, status, createdAt }` to the connection's member only; anyone else
  gets 404. `status` is `open`, `resolved`, or `expired` (unresolved for 7 days).
- `PATCH /v1/mcp/authorizations/:uid/scopes` with `requestUid` resolves the request when the save reaches the
  requested level on that same connection. `mcp-scope-levels-updated` carries `viaRequest` and `requestResolved`.
- The table is also the "Blocked by permissions" record for the activity drawer (LAB-2938).

## Call limits

Each tool has one call type: `read`, `contact_read` (`get_member`, `get_team`, `get_project`, `get_event`), `write`,
or `forum_post` (a Forum member proof with write access). One counter per member and call type is shared by every tool
and every pod. A contact read counts each member in the response who has an email, Telegram, or LinkedIn value.
A page with more of those members than remain is refused and returns none of them. Draft numbers, the 80% warning ratio and the 5× PL infra multiplier are in
`apps/web-api/src/mcp/mcp-limits.config.ts`. The tier comes from the PL infra policy. A directory admin sets a
per-member override, with an optional end date, at `/v1/admin/mcp/limits`. Each change is stored with the admin and
the time.

Over the limit the call is refused. The message names the call type, the usage, the limit and the reset time, and tells
the agent to inform the member and point them to Settings → MCP connections. No access request is created. At 80% the
tool result includes that warning once per window. If the cache is down, contact reads, writes and forum posts are
refused. Reads are allowed.

`GET /v1/mcp/limits` returns the member's usage. The same Settings page shows it. Directory admins also see usage,
recent limits and overrides there. Each tool call sends `callType` and `limitResult` (`allowed`, `warned` or `limited`)
on `mcp-<tool>-called`.
