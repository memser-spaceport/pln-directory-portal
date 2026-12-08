// The controller injects MembersService, whose import chain reaches the `ai` / `@ai-sdk/*` packages (untranspiled ESM
// this jest config can't parse); stub them like teams-roster-authz.spec.ts.
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { TeamViewersEmailRunResponseSchema, TeamViewersResponseSchema } from 'libs/contracts/src/schema/team-viewers';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { TeamViewersEmailJob } from './team-viewers-email.job';
import { TeamViewersServiceController } from './team-viewers-service.controller';
import { TeamViewersController } from './team-viewers.controller';
import type { TeamViewersSummary } from './team-viewers.service';

const ACME = { uid: 'acme', name: 'Acme', logoUrl: null };
const SUMMARY: TeamViewersSummary = {
  team: ACME,
  total: 1,
  outsideNetwork: { count: 0, lastViewedAt: null },
  roleMix: [{ role: 'investor', count: 1 }],
  roleMixLabel: '1 investor',
  viewers: [
    {
      memberUid: 'm1',
      name: 'Daniel',
      imageUrl: null,
      roleTitle: 'Partner',
      teamName: 'VC',
      isInvestor: true,
      views: 2,
      lastViewedAt: '2026-12-01T10:00:00.000Z',
    },
  ],
  missing: ['deals'],
  investorCount: 1,
};

function setup(
  caller: Record<string, unknown> | null,
  team: typeof ACME | null = ACME,
  currentMembers: string[] = ['lead', 'member']
) {
  const teamViewers = {
    liveTeam: jest.fn(async () => team),
    isCurrentTeamMember: jest.fn(async (_teamUid: string, memberUid: string) => currentMembers.includes(memberUid)),
    summary: jest.fn(async () => SUMMARY),
    toResponse: jest.fn((summary: TeamViewersSummary) => ({
      team: summary.team,
      windowDays: 60 as const,
      total: summary.total,
      outsideNetwork: summary.outsideNetwork,
      roleMix: summary.roleMix,
      roleMixLabel: summary.roleMixLabel,
      viewers: summary.viewers,
      missing: summary.missing,
    })),
  };
  const members = { findMemberByEmail: jest.fn(async () => caller) };
  return { controller: new TeamViewersController(teamViewers as never, members as never), teamViewers, members };
}

const req = { userEmail: 'lead@example.com' } as never;
const lead = { uid: 'lead', deletedAt: null, isDirectoryAdmin: false, leadingTeams: ['acme'] };
const member = { uid: 'member', deletedAt: null, isDirectoryAdmin: false, leadingTeams: [] };
const outsider = { uid: 'outsider', deletedAt: null, isDirectoryAdmin: false, leadingTeams: [] };

describe('GET v1/teams/:uid/viewers (LAB-3504)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.TEAM_VIEWERS_PAGE_ENABLED = 'true';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('needs a session (UserTokenValidation)', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TeamViewersController.prototype.getViewers)).toEqual([
      UserTokenValidation,
    ]);
  });

  it('answers a team lead with the viewers response', async () => {
    const { controller } = setup(lead);
    const response = await controller.getViewers('acme', req);
    expect(TeamViewersResponseSchema.parse(response)).toEqual(response);
    expect(response.roleMixLabel).toBe('1 investor');
  });

  it('answers a current team member who is not a lead (LAB-3534 R4)', async () => {
    const { controller, teamViewers } = setup(member);
    await expect(controller.getViewers('acme', req)).resolves.toEqual(expect.objectContaining({ total: 1 }));
    expect(teamViewers.isCurrentTeamMember).toHaveBeenCalledWith('acme', 'member');
  });

  it('answers a directory admin who is not on the team', async () => {
    const { controller, teamViewers } = setup({ ...outsider, isDirectoryAdmin: true });
    await expect(controller.getViewers('acme', req)).resolves.toEqual(expect.objectContaining({ total: 1 }));
    expect(teamViewers.isCurrentTeamMember).not.toHaveBeenCalled();
  });

  it.each([
    ['a member of another team', outsider],
    ['a former lead whose role on the team ended', { ...lead, uid: 'former' }],
    ['a deleted member', { ...member, deletedAt: new Date() }],
    ['an unknown caller', null],
  ])('refuses %s with 403', async (_label, caller) => {
    const { controller, teamViewers } = setup(caller);
    const call = controller.getViewers('acme', req);
    await expect(call).rejects.toBeInstanceOf(ForbiddenException);
    await expect(call).rejects.toThrow('Only the team members and directory admins can see who viewed this team');
    expect(teamViewers.summary).not.toHaveBeenCalled();
  });

  it('is 404 for an unknown or INACTIVE team', async () => {
    const { controller } = setup(lead, null);
    await expect(controller.getViewers('ghost', req)).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each(['false', 'FALSE', 'False'])('is 404 while TEAM_VIEWERS_PAGE_ENABLED is %s', async (value) => {
    process.env.TEAM_VIEWERS_PAGE_ENABLED = value;
    const { controller, teamViewers } = setup(lead);
    await expect(controller.getViewers('acme', req)).rejects.toBeInstanceOf(NotFoundException);
    expect(teamViewers.liveTeam).not.toHaveBeenCalled();
  });

  it.each([undefined, 'true', '1'])('is on while TEAM_VIEWERS_PAGE_ENABLED is %s (on unless false)', async (value) => {
    if (value === undefined) delete process.env.TEAM_VIEWERS_PAGE_ENABLED;
    else process.env.TEAM_VIEWERS_PAGE_ENABLED = value;
    const { controller } = setup(lead);
    await expect(controller.getViewers('acme', req)).resolves.toEqual(expect.objectContaining({ total: 1 }));
  });
});

describe('POST v1/service/activation-emails/team-viewers/run (LAB-3504)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, teams: [] })) };
  const controller = new TeamViewersServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('needs service auth', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TeamViewersServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['no body', undefined],
    ['no teams', { teamUids: [] }],
    ['a blank uid', { teamUids: [' '] }],
    ['21 teams', { teamUids: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
    ['a non-boolean renderOnly', { teamUids: ['acme'], renderOnly: 'yes' }],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given teams', async () => {
    const response = await controller.run({ teamUids: [' acme '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ teamUids: ['acme'], renderOnly: true });
    expect(TeamViewersEmailRunResponseSchema.parse(response)).toEqual(response);
  });
});

describe('F1 cron (LAB-3504)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([undefined, 'false'])('does nothing while ACTIVATION_F1_ENABLED is %s', async (value) => {
    if (value === undefined) delete process.env.ACTIVATION_F1_ENABLED;
    else process.env.ACTIVATION_F1_ENABLED = value;
    const runner = { run: jest.fn() };
    await new TeamViewersEmailJob(runner as never).run();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each(['true', 'True'])('runs when ACTIVATION_F1_ENABLED is %s', async (value) => {
    process.env.ACTIVATION_F1_ENABLED = value;
    const runner = { run: jest.fn().mockResolvedValue(undefined) };
    await new TeamViewersEmailJob(runner as never).run();
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it('runs once when on, and skips a tick while the previous run is going', async () => {
    process.env.ACTIVATION_F1_ENABLED = 'true';
    let finish!: () => void;
    const runner = {
      run: jest
        .fn()
        .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
        .mockResolvedValue(undefined),
    };
    const job = new TeamViewersEmailJob(runner as never);
    const first = job.run();
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and does not throw', async () => {
    process.env.ACTIVATION_F1_ENABLED = 'true';
    const runner = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new TeamViewersEmailJob(runner as never).run()).resolves.toBeUndefined();
  });
});
