import { PrismaService } from '../shared/prisma.service';
import { teamSearchWhere } from './team-search-where';
import {
  teamCollectionMemberRoleWhere,
  teamCollectionProjectsWhere,
  teamCollectionTeamWhere,
} from './team-collection-where';

const prisma = { $queryRaw: jest.fn(async () => []) } as unknown as Pick<PrismaService, '$queryRaw'>;
const logger = { info: jest.fn() };

describe('teamCollectionTeamWhere', () => {
  it('uses the Startups team set', async () => {
    const teams = await teamCollectionTeamWhere(prisma, 'startups');
    expect(teams).toEqual(await teamSearchWhere({ prisma, logger, filters: { startups: 'true' } }));
  });

  it('uses the Research teams set', async () => {
    const teams = await teamCollectionTeamWhere(prisma, 'research');
    expect(teams).toEqual(await teamSearchWhere({ prisma, logger, filters: { tags: 'DeSci|BCI' } }));
  });

  it('adds nothing for an unknown collection', async () => {
    expect(await teamCollectionTeamWhere(prisma, 'founders')).toBeUndefined();
  });

  it('keeps a current role on those teams, and their maintained or contributing projects', async () => {
    const teams = await teamCollectionTeamWhere(prisma, 'funds');
    expect(teamCollectionMemberRoleWhere(teams!, new Date('2026-12-15T12:00:00.000Z'))).toEqual({
      teamMemberRoles: {
        some: {
          team: teams,
          OR: [{ endDate: null }, { endDate: { gte: new Date('2026-12-15T12:00:00.000Z') } }],
        },
      },
    });
    expect(teamCollectionProjectsWhere(teams!)).toEqual({
      OR: [{ maintainingTeam: teams }, { contributingTeams: { some: teams } }],
    });
  });
});
