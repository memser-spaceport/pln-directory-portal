// The `ai` / `@ai-sdk/*` packages ship untranspiled ESM that this jest config can't parse;
// stub the module boundary, same pattern as teams-roster-authz.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
// cheerio and open-graph-scraper load undici, which needs web globals the jest node environment lacks.
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));

// Members first: the contract schemas import each other in a cycle.
import '../members/members.service';
import { ParticipantsReqValidationPipe } from '../pipes/participant-request-validation.pipe';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';

const STORED_PROFILE = {
  uid: 'inv-1',
  investmentFocus: ['AI'],
  typicalCheckSize: 250000,
  investInStartupStages: ['Seed'],
  investInFundTypes: ['Venture'],
};

const MEMBERS: Record<string, any> = {
  lead: { uid: 'lead', email: 'lead@example.com', isDirectoryAdmin: false, leadingTeams: ['team-1'] },
  admin: { uid: 'admin', email: 'admin@example.com', isDirectoryAdmin: true, leadingTeams: [] },
  manager: {
    uid: 'manager',
    email: 'manager@example.com',
    isDirectoryAdmin: false,
    leadingTeams: ['team-1'],
    effectivePermissionCodes: ['member.investor.manage'],
  },
};

const TEAM_PAGE_TEAM = {
  id: 'team-1',
  name: 'Acme',
  shortDescription: 'Short',
  website: 'https://example.com',
  contactMethod: 'team@example.com',
  longDescription: '<p>Long</p>',
  investorProfile: { ...STORED_PROFILE },
  isFund: true,
};

function setup() {
  const stored = {
    shortDescription: 'Short',
    investorProfile: { ...STORED_PROFILE },
  };
  const prisma: any = {
    team: {
      findUnique: jest.fn(async () => ({ uid: 'team-1', investorProfileId: stored.investorProfile.uid })),
      update: jest.fn(async ({ data }) => {
        if (data.shortDescription !== undefined) stored.shortDescription = data.shortDescription;
        return { uid: 'team-1' };
      }),
    },
    investorProfile: {
      update: jest.fn(async ({ data }) => {
        Object.assign(stored.investorProfile, data);
        return stored.investorProfile;
      }),
    },
    teamFocusArea: { deleteMany: jest.fn() },
    focusAreaHierarchy: { findMany: jest.fn(async () => []) },
    teamMemberRole: { update: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
    $transaction: jest.fn((run) => run(prisma)),
  };
  const teamsService: any = Object.create(TeamsService.prototype);
  Object.assign(teamsService, {
    prisma,
    logger: { info: jest.fn(), error: jest.fn() },
    membersService: {
      findMemberByEmail: async (email: string) => Object.values(MEMBERS).find((member) => member.email === email),
    },
    teamEnrichmentService: { handleUserFieldChange: jest.fn() },
    teamsHooksService: { postUpdateActions: jest.fn() },
    notificationService: { notifyForTeamEditApproval: jest.fn() },
    teamRoles: { announceApproved: jest.fn() },
  });
  const controller: any = Object.create(TeamsController.prototype);
  Object.assign(controller, { teamsService, profileActivity: { teamEdited: jest.fn() } });
  const save = (who: string, newData: object) => {
    const body = { participantType: 'TEAM', referenceUid: 'team-1', uniqueIdentifier: 'Acme', newData };
    const sent = new ParticipantsReqValidationPipe().transform(JSON.parse(JSON.stringify(body)), { type: 'body' });
    return controller.updateOne('team-1', sent, { userEmail: MEMBERS[who].email });
  };
  return { stored, save, prisma };
}

describe('investor profile on team edit', () => {
  it('lets a team lead save other fields when the request echoes the stored investor profile', async () => {
    const { save, stored, prisma } = setup();
    await save('lead', { ...TEAM_PAGE_TEAM, shortDescription: 'Edited' });
    expect(stored.shortDescription).toBe('Edited');
    expect(stored.investorProfile).toEqual(STORED_PROFILE);
    expect(prisma.investorProfile.update).not.toHaveBeenCalled();
  });

  it('lets a team lead save other fields when the request tries to change the investor profile', async () => {
    const { save, stored, prisma } = setup();
    await save('lead', {
      ...TEAM_PAGE_TEAM,
      shortDescription: 'Edited',
      investorProfile: { ...STORED_PROFILE, typicalCheckSize: 1 },
    });
    expect(stored.shortDescription).toBe('Edited');
    expect(stored.investorProfile.typicalCheckSize).toBe(250000);
    expect(prisma.investorProfile.update).not.toHaveBeenCalled();
  });

  it.each(['admin', 'manager'])('lets a %s update the investor profile', async (who) => {
    const { save, stored } = setup();
    await save(who, {
      ...TEAM_PAGE_TEAM,
      investorProfile: { ...STORED_PROFILE, typicalCheckSize: 500000 },
    });
    expect(stored.investorProfile.typicalCheckSize).toBe(500000);
  });
});
