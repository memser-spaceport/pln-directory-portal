import { z } from 'zod';

/**
 * Requests for the Team Admin role (LAB-3815), under `/v1/teams/:uid/admin-requests`. A leaf module (only `zod`).
 * `@Api` does not validate bodies in this app, so the controller `safeParse`s them itself.
 */

/** `CLOSED`: the member left the team, lost approval or became a lead before anybody decided. */
export const TeamAdminRequestStatusSchema = z.enum(['OPEN', 'APPROVED', 'DECLINED', 'CLOSED']);
export type TeamAdminRequestStatus = z.infer<typeof TeamAdminRequestStatusSchema>;

/** Why the member cannot ask now. A refused `POST` has the same code in `reason`. */
export const TeamAdminRequestRefusalSchema = z.enum([
  'NOT_ON_TEAM',
  'NOT_APPROVED',
  'ALREADY_EDITS',
  'ALREADY_ASKED',
  'TOO_SOON',
]);
export type TeamAdminRequestRefusal = z.infer<typeof TeamAdminRequestRefusalSchema>;

export const MyTeamAdminRequestSchema = z.object({
  canRequest: z.boolean(),
  reason: TeamAdminRequestRefusalSchema.nullable(),
  /** Only with `TOO_SOON`: when the member may ask again. */
  nextRequestAt: z.string().nullable(),
  /**
   * `TEAM_LEADS`: people of the team, its leads and Team Admins. The value has its old name because a page that does not
   * know a value says "directory admin".
   */
  reviewedBy: z.enum(['TEAM_LEADS', 'DIRECTORY_ADMINS']),
  /** Leads first, then by name. Empty when Directory Admins review, and for someone who is not on the team. */
  reviewers: z.array(z.object({ uid: z.string(), name: z.string(), role: z.enum(['lead', 'admin']) })),
  /** The member's latest request for this team. */
  request: z
    .object({
      uid: z.string(),
      status: TeamAdminRequestStatusSchema,
      createdAt: z.string(),
      decidedAt: z.string().nullable(),
    })
    .nullable(),
});
export type MyTeamAdminRequest = z.infer<typeof MyTeamAdminRequestSchema>;

/** What a reviewer sees. */
export const TeamAdminRequestSchema = z.object({
  uid: z.string(),
  status: TeamAdminRequestStatusSchema,
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  decidedBy: z.object({ uid: z.string(), name: z.string() }).nullable(),
  member: z.object({
    uid: z.string(),
    name: z.string(),
    imageUrl: z.string().nullable(),
    /** The title on this team. */
    role: z.string().nullable(),
    /** Null for a member who was on the team before LAB-3815, and for one who left. */
    joinedAt: z.string().nullable(),
  }),
});
export type TeamAdminRequestView = z.infer<typeof TeamAdminRequestSchema>;

export const TeamAdminRequestListSchema = z.object({
  total: z.number().int().min(0),
  items: z.array(TeamAdminRequestSchema),
});
export type TeamAdminRequestList = z.infer<typeof TeamAdminRequestListSchema>;

export const CreateTeamAdminRequestBodySchema = z.object({}).strict();

export const TeamAdminRequestDecisionBodySchema = z.object({ decision: z.enum(['approve', 'decline']) }).strict();
export type TeamAdminRequestDecision = z.infer<typeof TeamAdminRequestDecisionBodySchema>['decision'];
