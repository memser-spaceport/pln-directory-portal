import { Prisma } from '@prisma/client';

export const TEAM_SEARCH_SELECT = Prisma.validator<Prisma.TeamSelect>()({
  uid: true,
  name: true,
  isFund: true,
  shortDescription: true,
  tier: true,
  priority: true,
  accessLevel: true,
  website: true,
  logo: {
    select: {
      uid: true,
      url: true,
    },
  },
  investorProfile: {
    select: {
      uid: true,
      investmentFocus: true,
      typicalCheckSize: true,
      investInStartupStages: true,
      type: true,
    },
  },
  industryTags: {
    select: {
      title: true,
    },
  },
  fundingStage: {
    select: {
      title: true,
    },
  },
});
