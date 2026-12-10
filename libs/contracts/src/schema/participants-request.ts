import { createZodDto } from 'nestjs-zod';
import { z } from 'nestjs-zod/z';
import { ProjectContributionSchema } from './project-contribution';

export const statusEnum = z.enum(['PENDING', 'APPROVED', 'REJECTED']);
export const participantTypeEnum = z.enum(['MEMBER', 'TEAM']);
const oldDataPostSchema = z.object({});
const teamMappingSchema = z.object({
  role: z.string().nullish().optional(),
  teamUid: z.string(),
  teamTitle: z.string(),
});

const skillsMappingSchema = z.object({
  uid: z.string(),
  title: z.string(),
});
const TechnologiesMappingSchema = z.object({
  uid: z.string(),
  title: z.string(),
});
const membershipSourcesMappingSchema = z.object({
  uid: z.string(),
  title: z.string(),
});
const industrTagsMappingSchema = z.object({
  uid: z.string(),
  title: z.string(),
});
const fundingStageMappingSchema = z.object({
  uid: z.string(),
  title: z.string(),
});
const newDataMemberSchema = z.object({
  name: z.string(),
  email: z.string(),
  plnStartDate: z.string().optional().nullable(),
  teamAndRoles: z.array(teamMappingSchema).optional(),
  skills: z.array(skillsMappingSchema).optional(),
  customSkills: z.array(z.string()).optional(),
  city: z.string().optional().nullable(),
  country: z.string().optional().nullable(),
  region: z.string().optional().nullable(),
  githubHandler: z.string().optional().nullable(),
  discordHandler: z.string().optional().nullable(),
  twitterHandler: z.string().optional().nullable(),
  linkedinHandler: z.string().optional().nullable(),
  blueskyHandler: z.string().optional().nullable(),
  telegramHandler: z.string().optional().nullable(),
  officeHours: z.string().optional().nullable(),
  ohInterest: z.array(z.string()).optional().default([]),
  ohHelpWith: z.array(z.string()).optional().default([]),
  imageUid: z.string().optional().nullish(),
  moreDetails: z.string().optional().nullish(),
  projectContributions: z.array(ProjectContributionSchema as any).optional(),
  bio: z.string().nullish(),
  signUpSource: z.string().nullish(),
  signUpMedium: z.string().nullish(),
  signUpCampaign: z.string().nullish(),
  referralCode: z.string().nullish(),
  referralLinkType: z.string().nullish(),
  isFeatured: z.boolean().nullish(),
  locationUid: z.string().nullish(),
  openToWork: z.boolean().nullish(),
  isVerified: z.boolean().nullish(),
  isUserConsent: z.boolean().nullish(),
  isSubscribedToNewsletter: z.boolean().nullish(),
  teamOrProjectURL: z.string().nullish(),
  hasInactiveEmail: z.boolean().nullish(),
});

const TEAM_LOCATIONS_LIMIT = 10;
const TEAM_LOCATION_LENGTH_LIMIT = 100;

const teamLocationsSchema = z
  .array(
    z
      .string()
      .refine((location) => location.trim().length > 0, 'Location cannot be empty')
      .refine((location) => location.trim().length <= TEAM_LOCATION_LENGTH_LIMIT, 'Location is too long')
  )
  .max(TEAM_LOCATIONS_LIMIT)
  .refine(
    (locations) => new Set(locations.map((location) => location.trim().toLowerCase())).size === locations.length,
    'Locations must be unique'
  );

const newDataTeamSchema = z.object({
  name: z.string(),
  website: z.string().optional().nullable(),
  project: z
    .object({
      projectUid: z.string().optional().nullable(),
    })
    .optional(),
  contactMethod: z.string().optional().nullable(),
  jobReferEmail: z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed.toLowerCase();
  }, z.string().email().nullable().optional()),
  jobReferCcEmails: z.preprocess((value) => {
    if (value == null) return [];
    if (!Array.isArray(value)) return value;
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0);
  }, z.array(z.string().email()).optional()),
  industryTags: z.array(industrTagsMappingSchema).default([]),
  fundingStage: fundingStageMappingSchema.nullable().optional(),
  technologies: z.array(TechnologiesMappingSchema).default([]),
  membershipSources: z.array(membershipSourcesMappingSchema).optional().nullable(),
  blog: z.string().optional().nullable(),
  shortDescription: z.string().optional().nullable(),
  longDescription: z.string().optional().nullable(),
  twitterHandler: z.string().optional().nullable(),
  linkedinHandler: z.string().optional().nullable(),
  telegramHandler: z.string().optional().nullable(),
  blueskyHandler: z.string().optional().nullable(),
  crunchbaseHandler: z.string().optional().nullable(),
  dateFounded: z.number().int().gte(1000).lte(9999).optional().nullable(),
  teamSize: z.union([z.number(), z.string()]).optional().nullable(),
  location: z.string().optional().nullable(),
  locations: teamLocationsSchema.optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional().nullable(),
  officeHours: z.string().optional().nullable(),
  logoUid: z.string().optional().nullable(),
  moreDetails: z.string().optional().nullable(),
  isFund: z.boolean().optional().default(false),
  investorProfile: z
    .object({
      investmentFocus: z.array(z.string()).optional().default([]),
      typicalCheckSize: z.number().nullable().optional(),
      investInStartupStages: z.array(z.string()).optional().default([]),
      investInFundTypes: z.array(z.string()).optional().default([]),
    })
    .optional()
    .nullable(),
});

export const ParticipantRequestMemberSchema = z.object({
  participantType: participantTypeEnum,
  oldData: oldDataPostSchema.optional().nullable(),
  newData: newDataMemberSchema,
  referenceUid: z.string().optional().nullable(),
  requesterEmailId: z.string().nullish(),
  uniqueIdentifier: z.string(),
});

export const ParticipantProcessRequestSchema = z.object({
  participantType: participantTypeEnum,
  status: statusEnum,
  referenceUid: z.string().optional().nullable(),
});

export const ParticipantRequestTeamSchema = z.object({
  participantType: participantTypeEnum,
  oldData: oldDataPostSchema.optional().nullable(),
  newData: newDataTeamSchema,
  referenceUid: z.string().optional().nullable(),
  requesterEmailId: z.string().nullish(),
  uniqueIdentifier: z.string(),
});

export const FindUniqueIdentiferSchema = z.object({
  type: participantTypeEnum,
  identifier: z.string(),
});

const ProcessParticipantRequest = z.object({
  status: statusEnum,
  isVerified: z.boolean(),
});
const ProcessBulkRequest = z.object({
  uid: z.string(),
  status: statusEnum,
  participantType: participantTypeEnum,
  isVerified: z.boolean(),
});
export class ProcessBulkParticipantRequest extends createZodDto(ProcessBulkRequest) {}
export class ProcessParticipantReqDto extends createZodDto(ProcessParticipantRequest) {}
export class FindUniqueIdentiferDto extends createZodDto(FindUniqueIdentiferSchema) {}
