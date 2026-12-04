import { EventEmitter2 } from '@nestjs/event-emitter';
import { JobsListQueryParams, JobsListResponseSchema } from '@protocol-labs-network/contracts';
import type { PrismaService } from '../shared/prisma.service';
import { PROTOCOL_LABS_TEAM_UID } from '../team-news/team-news-public-list.config';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import type { JobOpeningIngestItem } from './dto/ingest-job-openings.dto';
import { buildTeamTypeWhere, JobOpeningsQueryService } from './job-openings-query.service';
import { JobOpeningsService, resolveIngestBoardGroup } from './job-openings.service';
import { pinProtocolLabsThenPage } from './pin-protocol-labs-team';

/* LAB-3516: a source board listed as its own group under its host team (MetaMask under Consensys). */

const ingestItem = (overrides: Partial<JobOpeningIngestItem> = {}): JobOpeningIngestItem => ({
  status: 'New',
  companyName: 'Consensys',
  signalType: 'Open Role',
  roleTitle: 'Engineer',
  detectionDate: '2026-12-01T00:00:00.000Z',
  canonicalKey: 'k',
  dedupKey: 'https://job-boards.greenhouse.io/metamask/jobs/1',
  teamUid: 'consensys',
  ...overrides,
});

describe('boardGroup on ingest', () => {
  it.each([
    ['MetaMask', 'MetaMask'],
    ['  MetaMask  ', 'MetaMask'],
    ['', null],
    ['   ', null],
    ['x'.repeat(101), null],
    [null, null],
    [undefined, null],
  ])('%p stores %p', (value, expected) => {
    expect(resolveIngestBoardGroup(ingestItem({ boardGroup: value as string | null | undefined }))).toBe(expected);
  });

  const setup = (existing: unknown) => {
    const prisma = {
      jobOpening: { findUnique: jest.fn().mockResolvedValue(existing), upsert: jest.fn().mockResolvedValue({}) },
    };
    const service = new JobOpeningsService(
      prisma as unknown as PrismaService,
      { emit: jest.fn() } as unknown as EventEmitter2
    );
    return { prisma, service };
  };

  it('stores it on create', async () => {
    const { prisma, service } = setup(null);
    await service.ingestJobOpenings([ingestItem({ boardGroup: 'MetaMask' })]);
    expect(prisma.jobOpening.upsert.mock.calls[0][0].create.boardGroup).toBe('MetaMask');
  });

  it('writes it on update only when the item carries the field', async () => {
    const existing = { closedAt: null, id: 1, createdAt: new Date('2026-01-01') };
    const withField = setup(existing);
    await withField.service.ingestJobOpenings([ingestItem({ boardGroup: null })]);
    expect(withField.prisma.jobOpening.upsert.mock.calls[0][0].update).toHaveProperty('boardGroup', null);

    const withoutField = setup(existing);
    await withoutField.service.ingestJobOpenings([ingestItem()]);
    expect(withoutField.prisma.jobOpening.upsert.mock.calls[0][0].update).not.toHaveProperty('boardGroup');
  });
});

describe('board groups on the board list', () => {
  const role = (uid: string, boardGroup: string | null, date: string) => ({
    uid,
    teamUid: 'consensys',
    boardGroup,
    roleTitle: uid,
    roleCategory: null,
    seniority: null,
    location: [],
    workMode: null,
    sourceLink: `https://jobs.example/${uid}`,
    descriptionHtml: null,
    postedDate: new Date(date),
    detectionDate: new Date(date),
    updatedAt: new Date(date),
    department: null,
    payMin: null,
    payMax: null,
    payCurrency: null,
    payPeriod: null,
    equityNote: null,
  });
  const roles = [
    role('cs-1', null, '2026-12-01T00:00:00.000Z'),
    role('mm-1', 'MetaMask', '2026-12-03T00:00:00.000Z'),
    role('mm-2', 'MetaMask', '2026-12-02T00:00:00.000Z'),
  ];

  const groupBy = jest.fn();
  const findMany = jest.fn();
  const teamFindMany = jest.fn();
  const service = new JobOpeningsQueryService({
    member: { findUnique: jest.fn() },
    team: { findMany: teamFindMany },
    jobOpening: { count: jest.fn().mockResolvedValue(3), findMany, groupBy },
    teamFocusArea: {
      findMany: jest.fn().mockResolvedValue([
        {
          teamUid: 'consensys',
          focusAreaUid: 'f1',
          ancestorAreaUid: 'a1',
          focusArea: { title: 'Wallets' },
          ancestorArea: { title: 'Web3' },
        },
      ]),
    },
    jobOpeningInterest: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
    teamInterest: {
      groupBy: jest.fn().mockResolvedValue([{ teamUid: 'consensys', _count: { _all: 4 } }]),
      findMany: jest.fn().mockResolvedValue([]),
    },
  } as unknown as PrismaService);

  beforeEach(() => {
    jest.clearAllMocks();
    groupBy.mockResolvedValue([
      { teamUid: 'consensys', boardGroup: null, _count: { _all: 1 } },
      { teamUid: 'consensys', boardGroup: 'MetaMask', _count: { _all: 2 } },
    ]);
    findMany.mockResolvedValue(roles.map((r) => ({ ...r, team: { name: 'Consensys' } })));
    teamFindMany.mockImplementation(async (args: { select: Record<string, unknown> }) =>
      args.select.jobOpenings
        ? [
            {
              uid: 'consensys',
              name: 'Consensys',
              jobReferEmail: null,
              hasInactiveLeadEmails: false,
              logo: { url: 'https://logo.example/consensys.png' },
              communityAffiliations: [{ uid: 'aff' }],
              jobOpenings: roles,
            },
          ]
        : [{ uid: 'consensys', name: 'Consensys' }]
    );
  });

  it('lists a board group as its own network group without team-page data', async () => {
    const result = await service.listJobOpenings(JobsListQueryParams.parse({}));

    expect(result.totalGroups).toBe(2);
    expect(JobsListResponseSchema.safeParse(result).success).toBe(true);
    const [first, second] = result.groups;
    // Newest first: MetaMask's newest role is newer.
    expect(first.team).toEqual(
      expect.objectContaining({
        uid: 'consensys',
        name: 'MetaMask',
        boardGroup: 'MetaMask',
        teamType: 'network',
        logoUrl: null,
        focusAreas: [],
        inAppApplyAvailable: false,
        interestedInTeamCount: 0,
        viewerIsInterestedInTeam: false,
      })
    );
    expect(first.roles.map((r) => r.uid)).toEqual(['mm-1', 'mm-2']);
    expect(first.totalRoles).toBe(2);
    expect(second.team).toEqual(
      expect.objectContaining({
        name: 'Consensys',
        boardGroup: null,
        teamType: 'portfolio',
        logoUrl: 'https://logo.example/consensys.png',
        focusAreas: ['Web3'],
        inAppApplyAvailable: true,
        interestedInTeamCount: 4,
      })
    );
    expect(second.roles.map((r) => r.uid)).toEqual(['cs-1']);
  });

  it('sorts a board group by its own name', async () => {
    const az = await service.listJobOpenings(JobsListQueryParams.parse({ sort: 'company_az' }));
    expect(az.groups.map((g) => g.team.name)).toEqual(['Consensys', 'MetaMask']);
    const za = await service.listJobOpenings(JobsListQueryParams.parse({ sort: 'company_za' }));
    expect(za.groups.map((g) => g.team.name)).toEqual(['MetaMask', 'Consensys']);
  });

  it('keeps board groups off the host team page', () => {
    const where = service['buildWhere'](JobsListQueryParams.parse({ teamUid: 'consensys' })) as {
      AND: Record<string, unknown>[];
    };
    expect(where.AND).toContainEqual({ teamUid: 'consensys', boardGroup: null });
  });
});

describe('team type of a board group', () => {
  const affiliation = { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION };

  it('is never portfolio and always network', () => {
    expect(buildTeamTypeWhere('portfolio')).toEqual({
      boardGroup: null,
      team: { communityAffiliations: { some: affiliation } },
    });
    expect(buildTeamTypeWhere('network')).toEqual({
      OR: [{ boardGroup: { not: null } }, { team: { communityAffiliations: { none: affiliation } } }],
    });
  });
});

describe('Protocol Labs pin', () => {
  it('never pins a board group under Protocol Labs', () => {
    const ordered = [
      { teamUid: 'other', name: 'Other' },
      { teamUid: PROTOCOL_LABS_TEAM_UID, name: 'PL Board', isBoardGroup: true },
      { teamUid: PROTOCOL_LABS_TEAM_UID, name: 'Protocol Labs' },
    ];
    expect(pinProtocolLabsThenPage(ordered, 1, 10).map((e) => e.name)).toEqual(['Protocol Labs', 'Other', 'PL Board']);
  });
});
