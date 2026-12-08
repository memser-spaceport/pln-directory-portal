import { z } from 'zod';

/**
 * F1 "Who viewed your team" (LAB-3504): the viewers page API and the service route that runs F1.
 *
 * A leaf module (only `zod`) so Jest can load it. The routes are plain Nest controller methods that `safeParse` and
 * answer 400 themselves; there is no ts-rest router for them.
 */

/** One category per viewer, first match wins, in this order of precedence (design D3). */
export const TEAM_VIEWER_ROLES = [
  'investor',
  'founder',
  'engineer',
  'designer',
  'product',
  'operations',
  'other',
] as const;
export type TeamViewerRole = typeof TEAM_VIEWER_ROLES[number];

/** Empty fields of a team profile, in display order. */
export const TEAM_PROFILE_MISSING_FIELDS = ['focusAreas', 'events', 'deals'] as const;
export type TeamProfileMissingField = typeof TEAM_PROFILE_MISSING_FIELDS[number];

export const TeamViewerRoleCountSchema = z.object({
  role: z.enum(TEAM_VIEWER_ROLES),
  count: z.number().int(),
});
export type TeamViewerRoleCount = z.infer<typeof TeamViewerRoleCountSchema>;

export const TeamViewerSchema = z.object({
  memberUid: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  /** The title of the viewer's primary team role (the main team, else the oldest role). */
  roleTitle: z.string().nullable(),
  /** The team of that role. */
  teamName: z.string().nullable(),
  isInvestor: z.boolean(),
  /** Views in the window. */
  views: z.number().int(),
  /** ISO 8601. */
  lastViewedAt: z.string(),
});
export type TeamViewer = z.infer<typeof TeamViewerSchema>;

/** `GET v1/teams/:uid/viewers`: signed in, the team's current members (leads or not) and directory admins only (LAB-3534). */
export const TeamViewersResponseSchema = z.object({
  team: z.object({ uid: z.string(), name: z.string(), logoUrl: z.string().nullable() }),
  /** Views of the last 60 UTC days count, today included (`TEAM_VIEWERS_WINDOW_DAYS` in web-api). */
  windowDays: z.literal(60),
  /** Distinct viewers: `viewers.length` plus `outsideNetwork.count` (LAB-3556). */
  total: z.number().int(),
  /**
   * Visitors who were not signed in (LAB-3554, `TeamPageAnonViewDay`), distinct by visitor id, in the window.
   * `lastViewedAt` is the latest of their views, null when `count` is 0. They have no name, so they are one aggregated
   * row, never part of `viewers` or `roleMix`.
   */
  outsideNetwork: z.object({ count: z.number().int(), lastViewedAt: z.string().nullable() }),
  /** Only roles with viewers; by count desc, then in `TEAM_VIEWER_ROLES` order. */
  roleMix: z.array(TeamViewerRoleCountSchema),
  /**
   * The email's label, e.g. "1 investor · 1 founder · 1 other · 12 outside the network"; '' when `total` is 0. The FE
   * shows it as is.
   */
  roleMixLabel: z.string(),
  /** Latest view first. */
  viewers: z.array(TeamViewerSchema),
  missing: z.array(z.enum(TEAM_PROFILE_MISSING_FIELDS)),
});
export type TeamViewersResponse = z.infer<typeof TeamViewersResponseSchema>;

/** `POST v1/service/activation-emails/team-viewers/run`: run F1 for these teams (QA). */
export const TeamViewersEmailRunRequestSchema = z.object({
  teamUids: z.array(z.string().trim().min(1)).min(1).max(20),
  /** Send and record nothing; return each team's rendered email. */
  renderOnly: z.boolean().optional(),
});
export type TeamViewersEmailRunRequest = z.infer<typeof TeamViewersEmailRunRequestSchema>;

export const TEAM_VIEWERS_RUN_TEAM_STATUSES = ['unknown-team', 'too-few-viewers', 'no-leads', 'ran'] as const;
export const TEAM_VIEWERS_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'not-sent',
  'rendered',
] as const;

export const TeamViewersEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  teams: z.array(
    z.object({
      teamUid: z.string(),
      teamName: z.string().nullable(),
      status: z.enum(TEAM_VIEWERS_RUN_TEAM_STATUSES),
      viewerCount: z.number().int(),
      /** Of `viewerCount`, the visitors who were not signed in (LAB-3556). */
      outsideNetworkCount: z.number().int(),
      investorCount: z.number().int(),
      roleMix: z.array(TeamViewerRoleCountSchema),
      roleMixLabel: z.string(),
      missing: z.array(z.enum(TEAM_PROFILE_MISSING_FIELDS)),
      recipients: z.array(
        z.object({
          memberUid: z.string(),
          status: z.enum(TEAM_VIEWERS_RUN_RECIPIENT_STATUSES),
          reason: z.string().optional(),
        })
      ),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
    })
  ),
});
export type TeamViewersEmailRunResponse = z.infer<typeof TeamViewersEmailRunResponseSchema>;
