import { TeamStatus } from '@prisma/client';

import { PrismaService } from '../shared/prisma.service';
import { teamSearchWhere } from './team-search-where';
import { memberSearchWhere } from '../members/member-search-where';
import { countedMemberTeamsWhere } from '../members/collection-count-where';

const prisma = { $queryRaw: jest.fn(async () => []) } as unknown as Pick<PrismaService, '$queryRaw'>;
const logger = { info: jest.fn() };

const where = (filters: Record<string, unknown>) => teamSearchWhere({ prisma, logger, filters });

const STARTUP_STAGES = {
  fundingStage: {
    title: {
      in: ['Pre-seed', 'Seed', 'Series A', 'Series B', 'Series C', 'Series D', 'Series E'],
      mode: 'insensitive',
    },
  },
};

const VENTURE_INVESTMENT = {
  membershipSources: {
    some: { title: { equals: 'Venture Investment', mode: 'insensitive' } },
  },
};

describe('teamSearchWhere startups', () => {
  it('keeps a startup funding stage or an active Venture Investment team', async () => {
    expect(await where({ startups: 'true' })).toEqual({
      AND: [
        { accessLevel: { not: 'L0' }, status: { not: TeamStatus.INACTIVE } },
        { OR: [STARTUP_STAGES, VENTURE_INVESTMENT] },
      ],
    });
  });

  it('still narrows a funding stage when Startups is off', async () => {
    expect(await where({ fundingStage: 'Seed' })).toEqual({
      AND: [
        { accessLevel: { not: 'L0' }, status: { not: TeamStatus.INACTIVE } },
        { fundingStage: { title: { in: ['Seed'], mode: 'insensitive' } } },
      ],
    });
  });

  it('lets a rail funding stage narrow Startups', async () => {
    const result = await where({ startups: 'true', fundingStage: 'Seed' });
    expect(result.AND).toContainEqual({
      AND: [
        { OR: [STARTUP_STAGES, VENTURE_INVESTMENT] },
        { fundingStage: { title: { in: ['Seed'], mode: 'insensitive' } } },
      ],
    });
  });
});

describe('teamSearchWhere memberCollection', () => {
  it('lists the teams a Members collection header counts', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T12:00:00.000Z'));
    const memberWhere = await memberSearchWhere(prisma, { collection: 'founders' });
    jest.useRealTimers();

    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T12:00:00.000Z'));
    expect(await where({ memberCollection: 'founders' })).toEqual({ AND: [countedMemberTeamsWhere(memberWhere)] });
    jest.useRealTimers();
  });

  it('adds nothing for an unknown collection', async () => {
    expect(await where({ memberCollection: 'staff' })).toEqual(await where({}));
  });
});
