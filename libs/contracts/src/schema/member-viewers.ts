import { z } from 'zod';
import { TeamViewerRoleCountSchema, TeamViewerSchema } from './team-viewers';

/**
 * M1 "Who viewed your profile" (LAB-3547): the viewers page API and the service route that runs M1.
 *
 * A leaf module (only `zod` and the F1 leaf `team-viewers`) so Jest can load it. The routes are plain Nest controller
 * methods that `safeParse` and answer 400 themselves; there is no ts-rest router for them. A viewer row, the role
 * categories and the role mix are the F1 shapes, so the FE can reuse its F1 row component.
 */

/** Empty fields of a member profile, in display order (email labels "Bio", "Skills", "Office hours"). */
export const MEMBER_PROFILE_MISSING_FIELDS = ['bio', 'skills', 'officeHours'] as const;
export type MemberProfileMissingField = typeof MEMBER_PROFILE_MISSING_FIELDS[number];

/**
 * `GET v1/members/:uid/viewers`: signed in, only the member `:uid` (no directory-admin access). 404 while
 * `MEMBER_VIEWERS_PAGE_ENABLED` is not `true` and for an unknown or deleted member; 403 for any other caller.
 */
export const MemberViewersResponseSchema = z.object({
  member: z.object({ uid: z.string(), name: z.string() }),
  /** Views of the last 30 UTC days count, today included (`MEMBER_VIEWERS_WINDOW_DAYS` in web-api). */
  windowDays: z.literal(30),
  /** Distinct viewers: `viewers.length` plus `outsideNetwork.count` (LAB-3555). */
  total: z.number().int(),
  /**
   * Visitors who were not signed in (LAB-3554), distinct by visitor id, in the window. `lastViewedAt` is the latest
   * of their views, null when `count` is 0. They have no name, so they are one aggregated row.
   */
  outsideNetwork: z.object({ count: z.number().int(), lastViewedAt: z.string().nullable() }),
  /** Only roles with viewers; by count desc, then in `TEAM_VIEWER_ROLES` order. */
  roleMix: z.array(TeamViewerRoleCountSchema),
  /** The email's label, e.g. "2 founders · 1 investor · 12 outside the network"; '' when `total` is 0. */
  roleMixLabel: z.string(),
  /** Latest view first. */
  viewers: z.array(TeamViewerSchema),
  /** Empty profile fields, in `MEMBER_PROFILE_MISSING_FIELDS` order; [] hides the card. */
  missing: z.array(z.enum(MEMBER_PROFILE_MISSING_FIELDS)),
});
export type MemberViewersResponse = z.infer<typeof MemberViewersResponseSchema>;

/** `POST v1/service/activation-emails/member-viewers/run`: run M1 for these members (QA). */
export const MemberViewersEmailRunRequestSchema = z.object({
  memberUids: z.array(z.string().trim().min(1)).min(1).max(20),
  /** Send and record nothing; return each member's rendered email. */
  renderOnly: z.boolean().optional(),
});
export type MemberViewersEmailRunRequest = z.infer<typeof MemberViewersEmailRunRequestSchema>;

/**
 * Why a member is or is not a recipient: `unknown-member` (none or deleted), `rejected` (access level or approval),
 * `job-aspirant`, `not-approved` (approval `PENDING` or no approval row; LAB-3565), `too-few-viewers` (under 3),
 * `page-off` (`MEMBER_VIEWERS_PAGE_ENABLED` is not `true`, so the primary button would 404; a render still shows the
 * email), `ran` (the send was tried; see `recipient`).
 */
export const MEMBER_VIEWERS_RUN_MEMBER_STATUSES = [
  'unknown-member',
  'rejected',
  'job-aspirant',
  'not-approved',
  'too-few-viewers',
  'page-off',
  'ran',
] as const;
export type MemberViewersRunMemberStatus = typeof MEMBER_VIEWERS_RUN_MEMBER_STATUSES[number];

export const MEMBER_VIEWERS_RUN_RECIPIENT_STATUSES = [
  'sent',
  'skipped',
  'failed',
  'dry-run',
  'preview',
  'rendered',
] as const;

export const MemberViewersEmailRunResponseSchema = z.object({
  mode: z.enum(['render', 'dry-run', 'preview', 'send']),
  members: z.array(
    z.object({
      memberUid: z.string(),
      memberName: z.string().nullable(),
      status: z.enum(MEMBER_VIEWERS_RUN_MEMBER_STATUSES),
      viewerCount: z.number().int(),
      /** Of `viewerCount`, the visitors who were not signed in (LAB-3555). */
      outsideNetworkCount: z.number().int(),
      investorCount: z.number().int(),
      roleMix: z.array(TeamViewerRoleCountSchema),
      roleMixLabel: z.string(),
      missing: z.array(z.enum(MEMBER_PROFILE_MISSING_FIELDS)),
      /** Only for `ran` (a send) or a render. `reason` is the send-rule skip reason (`cap`, `profile-updated`, ...). */
      recipient: z
        .object({ status: z.enum(MEMBER_VIEWERS_RUN_RECIPIENT_STATUSES), reason: z.string().optional() })
        .optional(),
      email: z.object({ subject: z.string(), preheader: z.string(), html: z.string(), text: z.string() }).optional(),
    })
  ),
});
export type MemberViewersEmailRunResponse = z.infer<typeof MemberViewersEmailRunResponseSchema>;
