import { faker } from '@faker-js/faker';
import { Member, Prisma } from '@prisma/client';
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

const membersFactory = Factory.define<Omit<Member, 'id'>>(({ sequence, onCreate }) => {
  onCreate(async (member) => {
    const locationUids = await (await getUidsFrom(Prisma.ModelName.Location)).map((result) => result.uid);
    member.locationUid = sample(locationUids) || '';
    const imageUids = await (
      await getUidsFrom(Prisma.ModelName.Image, { thumbnailToUid: null })
    ).map((result) => result.uid);
    member.imageUid = sample(imageUids) || '';
    return member;
  });

  const name = faker.helpers.unique(faker.name.firstName);
  const accessLevel = faker.helpers.arrayElement(['L0', 'L1', 'L2', 'L3', 'L4', 'Rejected']);

  return {
    uid: faker.helpers.slugify(`uid-${name.toLowerCase()}`),
    name,
    email: faker.internet.email(),
    // Null, not a second faked address: it is only ever set by a job-board
    // sign-up, and seeding one would make every fixture member look like they
    // had made a claim about where they work.
    teamEmail: null,
    imageUid: '',
    githubHandler: faker.internet.userName(name),
    discordHandler: faker.internet.userName(name),
    twitterHandler: faker.internet.userName(name),
    linkedinHandler: faker.internet.userName(name),
    blueskyHandler: faker.internet.userName(name),
    telegramHandler: faker.internet.userName(name),
    telegramUid: faker.helpers.slugify(`uid-tele-${name.toLowerCase()}`),
    officeHours: faker.helpers.arrayElement([null, faker.internet.url()]),
    ohStatus: null,
    ohInterest: [],
    ohHelpWith: [],
    customSkills: [],
    moreDetails: faker.helpers.arrayElement([null, faker.lorem.paragraph()]),
    plnFriend: faker.datatype.boolean(),
    airtableRecId: `airtable-rec-id-${sequence}`,
    externalId: null,
    bio: faker.datatype.string(),
    aboutYou: faker.datatype.string(),
    isFeatured: faker.datatype.boolean(),
    createdAt: faker.date.past(),
    approvedAt: faker.date.past(),
    plnStartDate: faker.date.past(),
    updatedAt: faker.date.recent(),
    locationUid: '',
    role: faker.name.jobTitle(),
    signUpSource: faker.company.name(),
    signUpCampaign: faker.company.name(),
    signUpMedium: faker.company.name(),
    // Null: a seeded member did not arrive through an invite, digest, or job-share link.
    referralCode: null,
    referralLinkType: null,
    isVerified: faker.datatype.boolean(),
    hasInactiveEmail: false,
    canViewCandidates: false,
    isServiceAccount: false,
    isUserConsent: faker.datatype.boolean(),
    isSubscribedToNewsletter: faker.datatype.boolean(),
    teamOrProjectURL: faker.internet.url(),
    openToWork: faker.datatype.boolean(),
    approveOnLogin: faker.datatype.boolean(),
    preferences: {
      showEmail: true,
      showGithubHandle: true,
      showTelegram: true,
      showLinkedin: true,
      showDiscord: false,
      showGithubProjects: false,
      showTwitter: true,
      showSubscription: true,
    },
    // One-time callout dismissals; a seeded member has dismissed nothing.
    uiFlags: {},
    isTierViewer: false,
    linkedInDetails: {},
    accessLevel,
    isInvestor: null,
    scheduleMeetingCount: 0,
    accessLevelUpdatedAt: faker.date.past(),
    deletedAt: accessLevel === 'Rejected' ? new Date() : null,
    deletionReason:
      accessLevel === 'Rejected'
        ? 'Your application to join the Protocol Labs network was not approved. You may reapply in the future.'
        : null,
    investorProfileId: null,
    jobSearchStatus: null,
    currentCompany: null,
  };
});

export const members = async () => await membersFactory.createList(25);

export const memberRelations = async (members) => {
  const skillUids = await getUidsFrom(Prisma.ModelName.Skill);

  return members.map((member, mIndex) => {
    const randomSkills = sampleSize(skillUids, random(0, 5));
    return {
      where: {
        uid: member.uid,
      },
      data: {
        ...(randomSkills.length && {
          skills: { connect: randomSkills },
        }),
        ...(mIndex === 0 && {
          memberRoles: { connect: [{ id: 1 }] },
        }),
      },
    };
  });
};
