// `ai` pulls in untranspiled ESM this jest config can't parse; `tool()` just needs to hand
// back its config object so `getTool()` yields something with a callable `execute`.
jest.mock('ai', () => ({ tool: (config: any) => config }));

import { TeamStatus } from '@prisma/client';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../../teams/team-public-visibility';
import { TeamsTool } from './teams.tool';

function setup(isLoggedIn = true) {
  const prisma = { team: { findMany: jest.fn().mockResolvedValue([]) } };
  const logger = { info: jest.fn() };
  const tool = new TeamsTool(logger as any, prisma as any).getTool(isLoggedIn) as any;
  return { prisma, tool };
}

describe('TeamsTool', () => {
  it('leaves out INACTIVE teams when there is no search term', async () => {
    const { prisma, tool } = setup(true);
    await tool.execute({});
    expect(prisma.team.findMany.mock.calls[0][0].where).toEqual({ status: { not: TeamStatus.INACTIVE } });
  });

  it('leaves out INACTIVE teams alongside a search term', async () => {
    const { prisma, tool } = setup(true);
    await tool.execute({ search: 'acme' });
    const where = prisma.team.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ not: TeamStatus.INACTIVE });
    expect(where.OR).toEqual(expect.arrayContaining([{ name: { contains: 'acme', mode: 'insensitive' } }]));
  });

  it('hides publicly hidden (L0) teams from signed-out callers', async () => {
    const { prisma, tool } = setup(false);
    await tool.execute({});
    expect(prisma.team.findMany.mock.calls[0][0].where).toEqual({
      AND: [{ status: { not: TeamStatus.INACTIVE } }, PUBLICLY_VISIBLE_TEAM_WHERE],
    });
  });
});
