/* eslint-disable prettier/prettier */
import { faker } from '@faker-js/faker';
import { Prisma, Team } from '@prisma/client';
import { Factory } from 'fishery';
import camelCase from 'lodash/camelCase';
import random from 'lodash/random';
import sample from 'lodash/sample';
import sampleSize from 'lodash/sampleSize';
import { prisma } from './../index';

const getUidsFrom = async (model, where = {}) => {
  return await prisma[camelCase(model)].findMany({
    select: {
      uid: true,
    },
    where,
  });
};

const randTier = () => [1, 2, 3, 4][Math.floor(Math.random() * 4)];
const tierToPriority = (tier: number) => {
  // tier 4 -> priority 1
  // tier 0 -> priority 5
  if (tier >= 0 && tier <= 4) return 5 - tier;
  return 99;
};

const teamsFactory = Factory.define<Omit<Team, 'id'>>(({ sequence, onCreate }) => {
  onCreate(async (team) => {
    const fundingStageUids = (await getUidsFrom(Prisma.ModelName.FundingStage)).map((r) => r.uid);
    team.fundingStageUid = sample(fundingStageUids) || '';
    const imageUids = (await getUidsFrom(Prisma.ModelName.Image, { thumbnailToUid: null })).map((r) => r.uid);
    team.logoUid = sample(imageUids) || '';
    return team;
  });

  const companyName = faker.helpers.unique(faker.company.name);

  return {
    uid: faker.helpers.slugify(`uid-${companyName.toLowerCase()}`),
    name: companyName,
    logoUid: null,
    blog: faker.internet.url(),
    website: faker.internet.url(),
    contactMethod: faker.helpers.arrayElement([null, faker.internet.url(), faker.internet.email()]),
    jobReferEmail: faker.helpers.arrayElement([null, faker.internet.email()]),
    jobReferCcEmails: [],
    twitterHandler: faker.name.firstName(),
    officeHours: faker.name.firstName(),
    linkedinHandler: faker.name.firstName(),
    telegramHandler: faker.name.firstName(),
    isFeatured: faker.datatype.boolean(),
    shortDescription: faker.helpers.arrayElement([null, faker.lorem.sentence()]),
    longDescription: faker.helpers.arrayElement([null, faker.lorem.paragraph()]),
    moreDetails: faker.helpers.arrayElement([null, faker.lorem.paragraph()]),
    plnFriend: faker.datatype.boolean(),
    airtableRecId: `airtable-rec-id-${sequence}`,
    createdAt: faker.date.past(),
    updatedAt: faker.date.recent(),
    profileUpdatedAt: null,
    fundingStageUid: null,
    lastModifiedBy: null,
    investorProfileId: null,
    isFund: faker.datatype.boolean(),
    hasInactiveLeadEmails: false,
    accessLevel: 'L1',
    accessLevelUpdatedAt: faker.date.past(),
    blueskyHandler: faker.helpers.arrayElement([null, faker.name.firstName()]),
    crunchbaseHandler: faker.helpers.arrayElement([null, faker.helpers.slugify(companyName.toLowerCase())]),
    dateFounded: faker.helpers.arrayElement([null, faker.datatype.number({ min: 1990, max: 2024 })]),
    portfolioIsland: null,
    portfolioStartYear: null,
    portfolioEndYear: null,
    portfolioMapLogoUid: null,
    teamSize: faker.helpers.arrayElement([null, String(faker.datatype.number({ min: 1, max: 500 }))]),
    ...((): { location: string | null; locations: string[] } => {
      const locations = faker.helpers.arrayElement([
        [],
        [faker.address.city()],
        [faker.address.city(), faker.address.city()],
      ]);
      return { location: locations[0] ?? null, locations };
    })(),
    status: 'ACTIVE',
    // Keep tier/priority in sync in fixtures.
    ...((): { tier: number; priority: number } => {
      const tier = randTier();
      return { tier, priority: tierToPriority(tier) };
    })(),
  };
});

export const teams = async () => await teamsFactory.createList(40);

export const teamRelations = async (teams) => {
  const industryTagUids = await getUidsFrom(Prisma.ModelName.IndustryTag);
  const membershipSourceUids = await getUidsFrom(Prisma.ModelName.MembershipSource);
  const technologyUids = await getUidsFrom(Prisma.ModelName.Technology);

  return teams.map((team) => {
    const randomTechnologies = sampleSize(technologyUids, random(0, technologyUids.length));

    return {
      where: { uid: team.uid },
      data: {
        industryTags: { connect: sampleSize(industryTagUids, 3) },
        membershipSources: { connect: sampleSize(membershipSourceUids, 3) },
        ...(randomTechnologies.length && { technologies: { connect: randomTechnologies } }),
      },
    };
  });
};
