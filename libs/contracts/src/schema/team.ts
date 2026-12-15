import { createZodDto } from '@abitia/zod-dto';
import { z } from 'zod';
import { ResponseFundingStageSchema } from './funding-stage';
import { ResponseImageWithRelationsSchema } from './image';
import { ResponseIndustryTagSchema } from './industry-tag';
import { ResponseCommunityAffiliationSchema } from './community-affiliation';
import { ResponseMembershipSourceSchema } from './membership-source';
import { QueryParams, RETRIEVAL_QUERY_FILTERS } from './query-params';
import { ResponseTeamMemberRoleSchema } from './team-member-role';
import { ResponseTechnologySchema } from './technology';
import { ResponseAskSchema, ResponseAskSchemaWithRelationsSchema } from './ask';

export const TeamSchema = z.object({
  id: z.number().int(),
  uid: z.string(),
  name: z.string(),
  logoUid: z.string().nullish(),
  blog: z.string().nullish(),
  website: z.string().nullish(),
  contactMethod: z.string().nullish(),
  jobReferEmail: z.string().email().nullish(),
  jobReferCcEmails: z.array(z.string().email()).nullish(),
  twitterHandler: z.string().nullish(),
  shortDescription: z.string().nullish(),
  longDescription: z.string().nullish(),
  isFeatured: z.boolean().nullish(),
  plnFriend: z.boolean(),
  startDate: z.date().or(z.string()).nullish(),
  endDate: z.date().or(z.string()).nullish(),
  airtableRecId: z.string().nullish(),
  createdAt: z.date().or(z.string()),
  updatedAt: z.date().or(z.string()),
  fundingStageUid: z.string().nullish(),
  linkedinHandler: z.string().nullish(),
  officeHours: z.string().nullish(),
  /**
   * Legacy field (0..4, -1 = NA). Kept for backward compatibility.
   * Prefer using `priority` in new clients.
   */
  tier: z.number().int().nullish(),

  /**
   * New field for PL Network team prioritization.
   * 1 = highest importance, 5 = lowest importance, 99 = NA (Not Assigned).
   */
  priority: z.number().int().nullish(),

  /**
   * Bluesky handle. Accepts `@handle`, a bare handle, or a bsky.app profile URL;
   * stored/returned as the bare handle.
   */
  blueskyHandler: z.string().nullish(),
  /**
   * Crunchbase organization reference. Accepts an org slug, an `organization/slug`
   * path, or a full crunchbase.com URL; stored/returned as the bare slug.
   */
  crunchbaseHandler: z.string().nullish(),
  /** Founding year, as a 4-digit integer (e.g. 2014). */
  dateFounded: z.number().int().gte(1000).lte(9999).nullish(),
  /** Employee count (as a number) or a range label (e.g. "11-50"). Stored as text. */
  teamSize: z.union([z.number(), z.string()]).nullish(),
  /** The HQ: always the first of `locations`. Free-text place label, e.g. "San Francisco, United States". */
  location: z.string().nullish(),
  /** Free-text place labels; the first one is the HQ. */
  locations: z.array(z.string()).optional(),
  /** Defaults to ACTIVE for teams without a value. */
  status: z.enum(['ACTIVE', 'INACTIVE']).nullish(),
});

export const CreateTeamSchema = TeamSchema.pick({
  name: true,
  logoUid: true,
  blog: true,
  website: true,
  contactMethod: true,
  jobReferEmail: true,
  jobReferCcEmails: true,
  twitterHandler: true,
  shortDescription: true,
  longDescription: true,
  plnFriend: true,
  fundingStageUid: true,
  blueskyHandler: true,
  crunchbaseHandler: true,
  dateFounded: true,
  teamSize: true,
  location: true,
  locations: true,
  status: true,
});

export const ResponseTeamSchema = TeamSchema.omit({ id: true }).strict();

export const ResponseTeamWithRelationsSchema = ResponseTeamSchema.extend({
  logo: ResponseImageWithRelationsSchema.optional(),
  membershipSources: ResponseMembershipSourceSchema.array().optional(),
  communityAffiliations: ResponseCommunityAffiliationSchema.array().optional(),
  industryTags: ResponseIndustryTagSchema.array().optional(),
  fundingStage: ResponseFundingStageSchema.optional(),
  teamMemberRoles: ResponseTeamMemberRoleSchema.array().optional(),
  technologies: ResponseTechnologySchema.array().optional(),
  asks: ResponseAskSchemaWithRelationsSchema.array().optional(),
  /** Present when the caller is authenticated; false for anonymous requests. */
  isFollowed: z.boolean().optional(),
});

export const TeamQueryableFields = ResponseTeamSchema.keyof();

export const TeamRelationalFields = ResponseTeamWithRelationsSchema.pick({
  logo: true,
  membershipSources: true,
  communityAffiliations: true,
  industryTags: true,
  fundingStage: true,
  teamMemberRoles: true,
  technologies: true,
  asks: true,
}).strip();

export const TeamQueryParams = QueryParams({
  queryableFields: TeamQueryableFields,
  relationalFields: TeamRelationalFields,
});

export const TeamDetailQueryParams = TeamQueryParams.unwrap().pick(RETRIEVAL_QUERY_FILTERS).optional();

export const TeamCrawlIndexItemSchema = z.object({
  uid: z.string(),
  updatedAt: z.string(),
});

export const TeamCrawlIndexResponseSchema = z.object({
  teams: z.array(TeamCrawlIndexItemSchema),
});

export const TeamFilterQueryParams = z.object({
  searchBy: z.string().optional(),
  membershipSources: z.string().optional(),
  communityAffiliations: z.string().optional(),
  focusAreas: z.string().optional(),
  tags: z.string().optional(),
  fundingStage: z.string().optional(),
  /** Startups collection: startup funding stages, or membership source Venture Investment. */
  startups: z.boolean().optional(),
  /** Members collection whose counted teams this list shows: founders, investors, researchers, plStaff, or recent. */
  memberCollection: z.enum(['founders', 'investors', 'researchers', 'plStaff', 'recent']).optional(),
  isFund: z.boolean().optional(),
  isRecent: z.boolean().optional(),
  minTypicalCheckSize: z.number().min(0).optional(),
  maxTypicalCheckSize: z.number().min(0).optional(),
  investmentFocus: z.array(z.string()).optional(),
  sort: z.enum(['name:asc', 'name:desc']).optional(),
  page: z.number().positive().optional(),
  limit: z.number().positive().max(100).optional(),
  tiers: z.union([z.string(), z.array(z.number())]).optional(),
  /**
   * New filter: comma-separated priorities (1..5, NA)
   * Example: priorities=1,2,NA
   */
  priorities: z.union([z.string(), z.array(z.union([z.number(), z.string()]))]).optional(),
  /**
   * When true, return only teams the authenticated member follows (intersected with other filters).
   * Anonymous callers receive an empty list.
   */
  followingOnly: z
    .preprocess((v) => v === 'true' || v === true, z.boolean())
    .optional()
    .default(false),
  /**
   * Directory Admin only. ACTIVE (default) excludes inactive teams; INACTIVE returns
   * only inactive teams; ALL applies no status filter. Ignored for non-admin callers,
   * who are always scoped to active teams.
   */
  status: z.enum(['ACTIVE', 'INACTIVE', 'ALL']).optional(),
});

export class TeamDto extends createZodDto(TeamSchema) {}

export class CreateTeamSchemaDto extends createZodDto(CreateTeamSchema) {}

export class TeamFilterQueryParamsDto extends createZodDto(TeamFilterQueryParams) {}

export type TTeamResponse = z.infer<typeof ResponseTeamWithRelationsSchema>;

// ============================================
// Team Search Schemas
// ============================================

export const TeamSearchQueryParams = z.object({
  q: z.string().describe('Team name search query'),
  limit: z.number().default(5).describe('Max results to return'),
});

export const TeamSearchMatchSchema = z.object({
  uid: z.string(),
  name: z.string(),
  score: z.number(),
  logo: z.string().nullable(),
});

export const ResponseTeamSearchResultSchema = z.object({
  matches: z.array(TeamSearchMatchSchema),
});

export class TeamSearchQueryParamsDto extends createZodDto(TeamSearchQueryParams) {}
export class ResponseTeamSearchResultDto extends createZodDto(ResponseTeamSearchResultSchema) {}
