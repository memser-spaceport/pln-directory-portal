## Context

- Views: `TeamPageViewDay` (`teamUid`, `memberUid`, `day` UTC date, `views`, `lastViewedAt`; PK `(teamUid, memberUid, day)`, `@@index([teamUid, day])`, `@@index([memberUid])`), written by `POST v1/teams/:uid/views` (LAB-3507). The write keeps every viewer; the reader applies the exclusions (team-page-views TPV-3).
- Send: `ActivationEmailService.send(input)` (LAB-3506) applies no-email, opted-out, came-back, profile-updated (member and `teamUid`), the 90-day cap with claim/release, the activation footer, the stop link and the List-Unsubscribe headers. Dry run is the default (`ACTIVATION_EMAIL_DRY_RUN`).
- Model for the cron and the service route: `job-match/` (`JobMatchJob` with `@Cron(process.env.JOB_MATCH_CRON || ...)`, `JobMatchServiceController` under `v1/service` with `ServiceAuthGuard`).
- Model for the contract: `libs/contracts/src/schema/activation-emails.ts`, a leaf zod module; the controller `safeParse`s and answers 400 itself; no ts-rest router.

## Decisions

### D1. Who is a viewer

A viewer of team T is a member M with at least one `TeamPageViewDay` row for T whose `day` is in the window, where:

- T exists and `T.status <> 'INACTIVE'`;
- M is not deleted (`deletedAt IS NULL`) and `M.accessLevel` is not `Rejected`;
- M has no `TeamMemberRole` on T, whatever its `endDate` (a former member is still "their own team");
- M has no `PolicyAssignment` to the policy with code `pl_infra_team_pl_internal` (`PL_INFRA_POLICY_CODE`, the same set as `PlInfraMembersService`);
- M's profile is reachable in the directory: `directoryVisibleMemberWhere()` (`members/member-visibility.ts`). This also drops members whose approval is `REJECTED`. **Beyond the brief:** the page names every viewer, so a member whose profile is hidden from the directory must not be counted or named. The count in the email and the list on the page stay the same set.

The window is the last 30 UTC days, today included: `day >= (UTC today) - 29 days`, the same "30 UTC days" as the LAB-3507 backfill. A viewer counts once; `views` = sum of the rows' `views`, `lastViewedAt` = max.

Query, in two steps:

1. One raw SQL statement (rule 21: `TeamPageViewDay` has no Prisma relations, and Prisma cannot group it with anti-joins on `TeamMemberRole` and the policy tables):

```sql
SELECT v."teamUid", v."memberUid", SUM(v."views")::int AS "views", MAX(v."lastViewedAt") AS "lastViewedAt"
FROM "TeamPageViewDay" v
JOIN "Team" t ON t."uid" = v."teamUid" AND t."status" <> 'INACTIVE'
JOIN "Member" m ON m."uid" = v."memberUid" AND m."deletedAt" IS NULL AND m."accessLevel" IS DISTINCT FROM 'Rejected'
WHERE v."day" >= ${windowStart}::date
  ${teamUids ? Prisma.sql`AND v."teamUid" IN (${Prisma.join(teamUids)})` : Prisma.empty}
  AND NOT EXISTS (SELECT 1 FROM "TeamMemberRole" r WHERE r."teamUid" = v."teamUid" AND r."memberUid" = v."memberUid")
  AND NOT EXISTS (
    SELECT 1 FROM "PolicyAssignment" pa JOIN "Policy" p ON p."uid" = pa."policyUid"
    WHERE pa."memberUid" = v."memberUid" AND p."code" = ${PL_INFRA_POLICY_CODE}
  )
GROUP BY v."teamUid", v."memberUid"
```

`windowStart` is computed in TypeScript as a `YYYY-MM-DD` UTC string, so the session time zone cannot shift it.

Index use: for one team (the page, the service route) the planner uses `TeamPageViewDay_teamUid_day_idx` as a range scan; the anti-joins use the `TeamMemberRole (memberUid, teamUid)` unique index and `PolicyAssignment_memberUid_idx` + `Policy.code` unique. For the weekly run over all teams there is no index on `day` alone, so Postgres scans the table: one row per team, member and day, well under a million rows a year, once a week. If it grows, `@@index([day])` is an additive migration; not added now.

2. Prisma: `member.findMany({ where: { uid: { in: memberUids }, AND: [directoryVisibleMemberWhere()] }, select: { uid: true } })`, in chunks of 1,000 uids, keeps the visible members. The rows of the other members are dropped in memory. The page and the email both call `TeamViewersService.viewers(...)`, so they cannot disagree.

### D2. Investor

A viewer is an investor when they match the member directory's "Show all Investors" filter (`MembersService.searchMembers` with `isInvestor`): `isInvestor` true or null with a policy of role `investor`, an investor profile with SEC rules accepted and a type, and the FUND / ANGEL / ANGEL_AND_FUND completeness rules. That `where` is extracted unchanged into `members/member-investor-where.ts` (`investorMemberWhere()`), and `searchMembers` uses it from there (a move, not a behaviour change). F1 runs `member.findMany({ where: { uid: { in: viewerUids }, AND: [investorMemberWhere()] }, select: { uid: true } })`. So the page's Investor badge marks exactly the members the directory lists as investors. `getInvestorTypeCounts` keeps its own copy (out of scope).

### D3. Role mix

Each viewer gets one category, first match wins:

1. `investor`: D2.
2. `founder`: any of the viewer's `TeamMemberRole` rows has a `role` title or a `roleTags` entry that contains `founder`, case-insensitive ("Co-Founder & CEO", "cofounder"). **Beyond the brief:** `roleTags` too, because the directory's Founder role filter reads `roleTags`.
3. Otherwise the viewer's primary role title, lower-cased, against these rules in order:

| Category     | The title matches (regex, `i`)                                                                                                                                                                            | Examples                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `designer`   | `design\|\bux\b\|\bui\b\|creative\|art director\|illustrat`                                                                                                                                               | Product Designer, UX Researcher, Design Engineer                |
| `engineer`   | `engineer\|developer\|\bdev\b\|devops\|\bcto\b\|architect\|programmer\|scientist\|research\|\bsre\b\|\bswe\b\|technical\|technolog\|cryptograph\|\bml\b`                                                  | Protocol Engineer, Engineering Manager, CTO, Research Scientist |
| `product`    | `\bproduct\b\|\bpm\b\|\bcpo\b`                                                                                                                                                                            | Head of Product, PM                                             |
| `operations` | `operation\|\bops\b\|\bcoo\b\|chief of staff\|\bpeople\b\|\bhr\b\|human resources\|talent\|recruit\|financ\|\bcfo\b\|accounting\|legal\|counsel\|admin\|office manager\|program manager\|project manager` | COO, Chief of Staff, Program Manager                            |
| `other`      | anything else, or no title                                                                                                                                                                                | CEO, Partner, Marketing Lead                                    |

"Primary role": the `mainTeam` role, else the role with the lowest `id`. The same role gives the row's `roleTitle` (trimmed, null when empty) and `teamName`.

`roleMix` holds only categories with a count, sorted by count desc, then in the order investor, founder, engineer, designer, product, operations, other.

Label text (email; the FE uses the same words): `{n} investor(s)`, `{n} founder(s)`, `{n} engineer(s)`, `{n} designer(s)`, `{n} in product`, `{n} in operations`, `{n} other`, joined by " · " (space, middle dot, space). Example: "1 investor · 1 founder · 1 engineer". One function, `roleMixLabel(roleMix)`, builds it; the email and the API's `roleMixLabel` both use it, so the FE has no formatter of its own (agreed with FE, Dec 2). It is `''` when there are no viewers.

### D4. Missing fields

`missing` is in this order, each only when empty:

- `focusAreas`: no `TeamFocusArea` row for the team.
- `events`: no upcoming event on the team profile. The rule of `GET v1/teams/:uid/events` upcoming (profile-events): a current member (role with no `endDate` or a future one) going to a visible event that has not ended, with `showOnProfile` and a listed guest. The guest `where` moves from `ProfileEventsService.teamUpcoming` into an exported `teamUpcomingGuestWhere(memberUids, now)` in `pl-events/profile-events.ts`; `teamUpcoming` uses it, and F1 runs a `pLEventGuest.count` with it. No import of the pl-events Nest module.
- `deals`: no `Deal` with `vendorTeamUid` = team and status `ACTIVE`, and no `DealSubmission` with status `OPEN` whose `vendorTeamUid` or `authorTeamUid` is the team. A deal waiting for review counts as added. The team page shows no deals today, so "what viewers see" is the Deals page; see open questions.

### D5. Viewers page API

`GET v1/teams/:uid/viewers`, plain Nest controller in `team-viewers/`, `UserTokenValidation`, `@NoCache()`.

1. `TEAM_VIEWERS_PAGE_ENABLED` is not `true` → 404.
2. Team unknown or `INACTIVE` → 404.
3. Caller (`MembersService.findMemberByEmail`) not found or deleted → 403. Allowed when `isDirectoryAdmin` or `leadingTeams` includes the team (a `TeamMemberRole.teamLead` on it): the same rule as `TeamsService.validateRequestor`, which guards the team edit. Else 403. The ticket's "admins of that team" has no own model: a team's admins are its leads; directory admins are added.
4. 200 with the shared-brief response (contract below). No paging: the list is all viewers of the window, sorted `lastViewedAt` desc, then `memberUid`.

The uid in the path is the team uid (the FE route `/teams/{uid}/viewers` uses the uid like the team page).

Contract (`libs/contracts/src/schema/team-viewers.ts`, zod leaf module):

```ts
export const TEAM_VIEWER_ROLES = [
  'investor',
  'founder',
  'engineer',
  'designer',
  'product',
  'operations',
  'other',
] as const;
export const TEAM_PROFILE_MISSING_FIELDS = ['focusAreas', 'events', 'deals'] as const;

export const TeamViewersResponseSchema = z.object({
  team: z.object({ uid: z.string(), name: z.string(), logoUrl: z.string().nullable() }),
  windowDays: z.literal(30),
  total: z.number().int(), // distinct viewers = viewers.length
  roleMix: z.array(z.object({ role: z.enum(TEAM_VIEWER_ROLES), count: z.number().int() })),
  roleMixLabel: z.string(), // the email's label, e.g. "1 investor · 1 founder · 1 engineer"; '' when total is 0
  viewers: z.array(
    z.object({
      memberUid: z.string(),
      name: z.string(),
      imageUrl: z.string().nullable(),
      roleTitle: z.string().nullable(),
      teamName: z.string().nullable(),
      isInvestor: z.boolean(),
      views: z.number().int(),
      lastViewedAt: z.string(), // ISO 8601
    })
  ), // lastViewedAt desc
  missing: z.array(z.enum(TEAM_PROFILE_MISSING_FIELDS)),
});
```

Errors: 401 no session; 403 not a lead of the team and not a directory admin (also an unknown or deleted caller); 404 flag off, unknown team or `INACTIVE` team.

### D6. F1 recipients and the run

`TeamViewersEmailRunner.run({ teamUids?, renderOnly?, ignoreEnabledFlag? })`:

1. Teams: D1 step 1 + 2 for all teams (or `teamUids`), counted per team in memory. A team qualifies with `>= 3` viewers (`F1_MIN_VIEWERS`). `ACTIVATION_F1_TEAM_UIDS` (comma list, trimmed, empty entries ignored), when set, keeps only those teams; the service route ignores it.
2. Leads: `teamMemberRole.findMany` for the qualifying teams with `teamLead: true`, `endDate` null or in the future, member not deleted, `accessLevel` null or not `Rejected` (`OR [{ accessLevel: null }, { accessLevel: { not: 'Rejected' } }]`, since `not` alone drops nulls).
3. With `ACTIVATION_F1_INACTIVE_DAYS = N` (a positive integer; set it only after `lastSeenAt` has been collected for at least N days, see Risks): only leads with no `MemberActivity`, a null `lastSeenAt`, or `lastSeenAt < now - N days`; `notSeenSince = now - N days`, so `send` skips a lead who came back before the send. Unset (or not a positive integer, logged once): every lead, `notSeenSince: null`.
4. Per lead, the qualifying teams they lead, by viewers desc, then team name. For each in order: build the summary (D1–D4) and the email, call `send`. Stop at the first result that is not `skipped: profile-updated` (that skip is about the team; any other skip, a send or a failure is about the person). So one F1 per lead per run, about their most viewed team whose profile was not updated in 90 days.
5. Leads run one at a time (the claim takes a per-member lock; volume is small). A thrown error for one lead is logged and the run goes on. The run logs counts by result.

`send` input: `{ memberUid, kind: 'team-viewers', notSeenSince, profilePrompt: true, teamUid, subject, preheader, html, text, trackProperties: { teamUid, viewerCount, investorCount, missing } }`.

### D7. Cron, flags, service route

- `TeamViewersEmailJob`: `@Cron(process.env.ACTIVATION_F1_CRON || '0 9 * * 1', { name: 'activation-f1-team-viewers', timeZone: 'UTC' })`. Runs only when `ACTIVATION_F1_ENABLED === 'true'`; else logs and returns. An in-process flag skips a tick while the previous run is still going.
- Several pods run the cron at the same time. In send mode the LAB-3506 claim (per-member advisory lock + cap) lets only one pod send to a lead; the others get `cap`. In dry-run every pod logs the same lines. No extra run lock.
- `POST v1/service/activation-emails/team-viewers/run`, `ServiceAuthGuard` (like `v1/service/job-match/run`). Body `{ teamUids: string[] (1–20 non-empty), renderOnly?: boolean }`, `safeParse`, 400 on a bad body. It ignores `ACTIVATION_F1_ENABLED` and the allowlist; the send rules, dry run and `IS_EMAIL_ENABLED` still apply. With `renderOnly: true` nothing is sent or claimed, and each team gets its rendered email (`subject`, `preheader`, `html`, `text`, for its first lead by name, with stop token `preview`), also under 3 viewers, so QA can see the email on an env where email is off (the LAB-3506 preview file sits on the pod's disk). Response:

```ts
{
  mode: 'render' | 'dry-run' | 'preview' | 'send',
  teams: {
    teamUid: string;
    teamName: string | null;
    status: 'unknown-team' | 'too-few-viewers' | 'no-leads' | 'ran';
    viewerCount: number;
    investorCount: number;
    roleMix: { role: TeamViewerRole; count: number }[];
    roleMixLabel: string;
    missing: TeamProfileMissingField[];
    recipients: { memberUid: string; status: 'sent' | 'skipped' | 'failed' | 'dry-run' | 'preview' | 'not-sent' | 'rendered'; reason?: string }[];
    email?: { subject: string; preheader: string; html: string; text: string };
  }[]
}
```

`not-sent` marks a lead whose turn went to another of their teams in the same call. With `renderOnly`, the lead the email was rendered for is `rendered` and the other leads are `not-sent`.

Env vars: `ACTIVATION_F1_ENABLED` (default off), `ACTIVATION_F1_CRON` (default `0 9 * * 1`), `ACTIVATION_F1_TEAM_UIDS` (default all), `ACTIVATION_F1_INACTIVE_DAYS` (default unset = every lead), `TEAM_VIEWERS_PAGE_ENABLED` (default off). Existing: `ACTIVATION_EMAIL_DRY_RUN` (default on), `IS_EMAIL_ENABLED`, `ACTIVATION_EMAIL_TOKEN_SECRET`, `WEB_UI_BASE_URL`, `WEB_API_BASE_URL`.

### D8. The email (Figma F1 13367:2162 desktop, 13367:2206 mobile)

Built from the `email-layout.ts` helpers in `team-viewers/team-viewers-email.ts`; `send` wraps it in `emailShell` with the activation footer. N = viewers, X = investors, Team = `oneLine(team.name)`, first name = `firstName(lead.name)`.

- Subject: `{N} people viewed {Team} this month`.
- Preheader: X = 0: `Make sure what they see is current.`; X = 1: `One of them is an investor. Make sure what they see is current.`; X ≥ 2: `{X} of them are investors. Make sure what they see is current.`
- Body column: padding 16px 60px 32px (24px sides on a phone, `email-pad-wide`), blocks 24px apart.
  1. Pill "Your team this month": `#e8edff` background, radius 100px, padding 3px 8px, Inter 12/16 500 `#1b4dff`, centred.
  2. 8px, "Hi {first name}," Inter 16/24 500, -0.3px, black, centred. A blank name gives "Hi there,".
  3. 8px, paragraph Inter 15/24 400 black, centred: **`{N} people`** (bold) ` viewed {Team}’s profile this month` + investor clause + `. Make sure what they see is up to date: company description, ` + link "events" + " you’re going to, and any " + link "deal" + ` for network teams.` Investor clause: X = 0 none; X = 1 `, and one of them is an investor`; X ≥ 2 `, and {X} of them are investors`. Curly ’ as in Figma. Desktop Figma says "company description" and links "events" and "deal"; mobile says "your description" with no links: we follow the desktop frame on both widths (decided Dec 2). Links, underlined `#1b4dff`, with the F1 UTM parameters: "events" → `${WEB_UI_BASE_URL}/events/all`, "deal" → `${WEB_UI_BASE_URL}/deals`.
  4. Cards, 12px apart, each `#f9fafb`, radius 10px, padding 20px (16px on a phone): title Inter 16/24 500 -0.3px black, 2px, line Inter 14/22 400 -0.2px `#455468`.
     - `{N} viewers this month` / the role-mix label (D3).
     - `Missing from your team profile` / `Focus areas · Events · Deals`, only the missing ones; no card when none.
  5. CTA block, centred, 12px apart: primary button "Keep your team profile up to date" (`button(..., { fullOnPhone: true })`) → `${WEB_UI_BASE_URL}/teams/{uid}?edit=profile&utm_source=activation_email&utm_medium=email&utm_campaign=f1`; link "See who viewed {Team}" Inter 14/20 500 `#1b4dff` with a 1px bottom rule → `${WEB_UI_BASE_URL}/teams/{uid}/viewers?utm_…`; note "Who they are is on LabOS, not in this email." Inter 12/18 `#667085`.
  6. Footer: the shared activation footer from `emailShell`, changed by this change (D10).
- While `TEAM_VIEWERS_PAGE_ENABLED` is off, the "See who viewed {Team}" link and the note are left out (the note points at a page the lead cannot open). **Beyond the brief:** the brief hides only the link.
- No viewer name, photo or uid is in the email, the subject or the preheader.
- Text version: the same lines in order, URLs after the link texts, then the service's footer text.
- All links carry `utm_source=activation_email&utm_medium=email&utm_campaign=f1` (`ACTIVATION_EMAIL_UTM` + `&utm_campaign=f1`). The footer links keep the shared `utm_source=activation_email&utm_medium=email`.

### D10. Shared activation footer (Figma instance 13367:2203 desktop, 13367:2247 mobile)

After LAB-3506 the shared footer changed in Figma: the "Stop these emails" line (`I13367:2203;13322:1507`) is hidden and a new row (`I13367:2203;13415:2256`, "Footer Unsubscribe") shows the reason and two links. `emailShell`'s activation footer becomes, under the unchanged "Cheers," / "The LabOS Team" and divider:

- "You received this email because you are a member of the Protocol Labs network." Inter 11px, normal line height (14px), `#8897ae`, centred.
- 8px, then "Manage preferences" and "Unsubscribe", Inter 12px 400 `#8897ae`, underlined, 8px apart, centred.
  - "Manage preferences" → `${WEB_UI_BASE_URL}/settings/email?utm_source=activation_email&utm_medium=email`.
  - "Unsubscribe" → the stop link of today (`/settings/email/stop?token=…`, same token).
- The text footer: the reason, then `Manage preferences: <url>` and `Unsubscribe: <url>`.
- `List-Unsubscribe` and `List-Unsubscribe-Post` do not change. J3 (LAB-3505) gets the same footer.

### D9. Goal metric

`ActivationEmailService.send` tracks `activation-email-sent` (PostHog, `distinctId` = recipient member uid) after SES accepts a real send, with `{ kind, teamUid, ...trackProperties }`. F1 passes `viewerCount`, `investorCount` and `missing`. Fire-and-forget like `trackActivationEmailsChanged`. Not tracked in dry-run or preview. Clicks: the UTM parameters on the FE page views. Opens: not tracked; the codebase has no open pixel and SES sends with no configuration set. Profile edits within 14 days: analysed later in PostHog from `TeamActivity`/events, not built here.

## Tests

- `team-viewers.service.spec.ts`: the SQL text has the window, the team filter, both anti-joins and the PL Infra code (mocked `$queryRaw`, check the template); PGlite in the scratchpad on the shipped SQL for the exclusions, the 30-day edge and the sums (not committed). Visible-member filter drops a hidden viewer from total, mix and list. Role mapping table cases (including "Product Designer", "Engineering Manager", "Co-Founder & CEO", roleTags founder, empty title). Mix order and labels. Missing fields: each of the three, a pending deal submission counts, an ended member's event does not.
- `team-viewers.controller.spec.ts`: flag off 404; unknown and `INACTIVE` team 404; non-lead 403; lead 200; directory admin 200; the response parses with `TeamViewersResponseSchema`.
- `team-viewers-email.spec.ts`: subject, preheader and body for X = 0, 1, 2; missing card present/absent and its order; link URLs with UTM; page flag off hides link and note; no viewer name in the HTML or text.
- `team-viewers-email.runner.spec.ts`: 2 viewers → no send; 3 → send to each lead; ended lead role and `Rejected` lead skipped; allowlist; one email per lead (most viewed team first; next team after `profile-updated`; stop after `cap`); `ACTIVATION_F1_INACTIVE_DAYS` unset → `notSeenSince: null`, set → cut-off and the recent lead not picked; `renderOnly` sends nothing.
- Job: `ACTIVATION_F1_ENABLED` unset → runner not called.
- Service route: bad body 400; `renderOnly` returns the email.
- `activation-email.service.spec.ts`: `notSeenSince: null` never skips `came-back`; `activation-email-sent` tracked once after a send, not in dry run, not after an SES failure.
- Extractions: the existing `searchMembers` investor and team-events specs still pass; a spec pins `investorMemberWhere()` to the old object.
- Each new test is checked to fail with its rule removed (mutation check).

## Risks

- `MemberActivity.lastSeenAt` is new (LAB-3506); right after release every lead looks inactive. `ACTIVATION_F1_INACTIVE_DAYS` MUST NOT be set until `lastSeenAt` has been collected for at least that many days; before that, the "inactive" run reaches leads who use LabOS daily. Keep it unset or wait N days after the LAB-3506 release.
- `TeamPageViewDay` starts from the LAB-3507 release plus the PostHog backfill; run the backfill before the first F1.
- Counting only directory-visible viewers can make the email count lower than the raw rows suggest; intended.
- The role mapping reads free-text titles; "other" will be large. The mapping is one table in code and can be tuned.
