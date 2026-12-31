// TeamsService's import chain reaches untranspiled ESM; stubbed like teams-search-stats.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());

import { CommunityAffiliationsService } from '../community-affiliations/community-affiliations.service';
import { FocusAreasService } from '../focus-areas/focus-areas.service';
import { FundingStagesService } from '../funding-stages/funding-stages.service';
import { IndustryTagsService } from '../industry-tags/industry-tags.service';
import { MembershipSourcesService } from '../membership-sources/membership-sources.service';
import { teamSearchWhere } from './team-search-where';
import { TeamsService } from './teams.service';

const LISTED = { accessLevel: { not: 'L0' }, status: { not: 'INACTIVE' } };

const findMany = jest.fn(async (_args: any): Promise<any[]> => []);
const table = { findMany };
const prisma = {
  industryTag: table,
  membershipSource: table,
  fundingStage: table,
  communityAffiliation: table,
  focusArea: table,
} as any;

const listWhere = async (filters = {}) =>
  ((await teamSearchWhere({ prisma, logger: { info: jest.fn() } as any, filters })) as any).AND;

describe('the number of teams under a filter option (LAB-3838)', () => {
  beforeEach(() => findMany.mockClear());

  const ROUTES: [string, { findAll(query: any): Promise<any> }][] = [
    ['industry tags', new IndustryTagsService(prisma)],
    ['membership sources', new MembershipSourcesService(prisma)],
    ['funding stages', new FundingStagesService(prisma)],
    ['community affiliations', new CommunityAffiliationsService(prisma)],
    ['focus areas', new FocusAreasService(prisma, {} as any, {} as any)],
  ];
  /** The where on teams, at every level of the focus area tree. */
  const teamWheres = (select: any): any[] =>
    [
      select.teams?.where,
      select.teamAncestorFocusAreas?.where.team,
      ...(select.children?.select ? teamWheres(select.children.select) : []),
    ].filter(Boolean);

  it.each(ROUTES)('%s: counts the teams that the list shows', async (name, service) => {
    await service.findAll({ type: 'Team' });
    const wheres = teamWheres(findMany.mock.calls[0][0].select);
    expect(wheres).toHaveLength(name === 'focus areas' ? 6 : 1);
    for (const where of wheres) expect(where).toEqual(LISTED);
    expect(await listWhere()).toEqual([LISTED]);
  });

  it.each(ROUTES)('%s: friends of PL, as in the list', async (_name, service) => {
    for (const plnFriend of ['true', 'false']) {
      findMany.mockClear();
      await service.findAll({ type: 'Team', plnFriend });
      const [where] = teamWheres(findMany.mock.calls[0][0].select);
      expect(where).toEqual(Object.assign({}, ...(await listWhere({ plnFriend }))));
    }
  });

  it.each(ROUTES)('%s: every option stays, and a form gets no teams', async (_name, service) => {
    await service.findAll({ type: 'Team' });
    await service.findAll({});
    expect(findMany.mock.calls.map(([args]) => args.where)).toEqual([undefined, undefined]);
    expect(teamWheres(findMany.mock.calls[1][0].select)).toEqual([]);
  });

  it('the priority counts use the same teams', async () => {
    const groupBy = jest.fn(async (_args: any) => [{ priority: 1, _count: { _all: 3 } }]);
    const service = Object.assign(Object.create(TeamsService.prototype), { prisma: { team: { groupBy } } });
    const counts = await service.getPriorityCounts({ AND: [{}] });
    expect(groupBy.mock.calls[0][0].where).toEqual({ ...LISTED, AND: [{}] });
    expect(counts[0]).toEqual({ priority: 1, count: 3 });
  });
});
