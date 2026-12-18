import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  MemberViewersEmailRunResponseSchema,
  MemberViewersResponseSchema,
} from 'libs/contracts/src/schema/member-viewers';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { MemberViewersEmailJob } from './member-viewers-email.job';
import { MemberViewersServiceController } from './member-viewers-service.controller';
import { MemberViewersController } from './member-viewers.controller';
import { MemberViewersService, type MemberViewersSummary } from './member-viewers.service';

const ALEX = { uid: 'alex', name: 'Alex' };
const SUMMARY: MemberViewersSummary = {
  member: ALEX,
  total: 1,
  outsideNetwork: { count: 0, lastViewedAt: null },
  roleMix: [{ role: 'investor', count: 1 }],
  roleMixLabel: '1 investor',
  viewers: [
    {
      memberUid: 'v1',
      name: 'Daniel',
      imageUrl: null,
      roleTitle: 'Partner',
      teamName: 'VC',
      isInvestor: true,
      views: 2,
      lastViewedAt: '2026-12-01T10:00:00.000Z',
    },
  ],
  missing: ['skills'],
  investorCount: 1,
};

/** A caller email maps to a member uid; `admin@` is a directory admin, who still gets 403 (R6). */
const CALLERS: Record<string, { uid: string; deletedAt: Date | null }> = {
  'alex@example.com': { uid: 'alex', deletedAt: null },
  'admin@example.com': { uid: 'admin', deletedAt: null },
  'other@example.com': { uid: 'other', deletedAt: null },
  'gone@example.com': { uid: 'alex', deletedAt: new Date('2026-01-01') },
};

function setup(profile: { uid: string; name: string; deletedAt: Date | null } | null = { ...ALEX, deletedAt: null }) {
  const prisma = {
    member: {
      findUnique: jest.fn(async ({ where }) => (where.email !== undefined ? CALLERS[where.email] ?? null : profile)),
    },
  };
  const service = new MemberViewersService(prisma as never);
  const summary = jest.spyOn(service, 'summary').mockResolvedValue(SUMMARY);
  return { controller: new MemberViewersController(service), summary };
}

const as = (email?: string) => ({ userEmail: email } as never);

describe('GET v1/members/:uid/viewers (LAB-3547)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.MEMBER_VIEWERS_PAGE_ENABLED = 'true';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('is behind UserTokenValidation', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, MemberViewersController.prototype.getViewers)).toEqual([
      UserTokenValidation,
    ]);
  });

  it('answers the member themselves with the contract body (windowDays 30)', async () => {
    const { controller, summary } = setup();
    const body = await controller.getViewers('alex', as(' Alex@Example.com '));
    expect(MemberViewersResponseSchema.parse(body)).toEqual({
      member: ALEX,
      windowDays: 30,
      total: 1,
      outsideNetwork: { count: 0, lastViewedAt: null },
      roleMix: SUMMARY.roleMix,
      roleMixLabel: '1 investor',
      viewers: SUMMARY.viewers,
      missing: ['skills'],
    });
    expect(summary).toHaveBeenCalledWith(ALEX);
  });

  it.each(['false', 'FALSE'])('is 404 while MEMBER_VIEWERS_PAGE_ENABLED is %s', async (value) => {
    process.env.MEMBER_VIEWERS_PAGE_ENABLED = value;
    await expect(setup().controller.getViewers('alex', as('alex@example.com'))).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('is on while MEMBER_VIEWERS_PAGE_ENABLED is unset (on unless false)', async () => {
    delete process.env.MEMBER_VIEWERS_PAGE_ENABLED;
    await expect(setup().controller.getViewers('alex', as('alex@example.com'))).resolves.toBeDefined();
  });

  it('is 404 for an unknown or deleted member', async () => {
    await expect(setup(null).controller.getViewers('alex', as('alex@example.com'))).rejects.toBeInstanceOf(
      NotFoundException
    );
    const deleted = setup({ ...ALEX, deletedAt: new Date('2026-01-01') });
    await expect(deleted.controller.getViewers('alex', as('alex@example.com'))).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('is 403 for another member, a directory admin, a deleted caller and a caller with no member', async () => {
    for (const email of [
      'other@example.com',
      'admin@example.com',
      'gone@example.com',
      'nobody@example.com',
      undefined,
    ]) {
      const { controller, summary } = setup();
      await expect(controller.getViewers('alex', as(email))).rejects.toBeInstanceOf(ForbiddenException);
      expect(summary).not.toHaveBeenCalled();
    }
  });
});

describe('POST v1/service/activation-emails/member-viewers/run (LAB-3547)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, members: [] })) };
  const controller = new MemberViewersServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('is behind ServiceAuthGuard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, MemberViewersServiceController)).toEqual([ServiceAuthGuard]);
  });

  it('runs the given members, render only when asked', async () => {
    const body = await controller.run({ memberUids: ['a', 'b'], renderOnly: true });
    expect(MemberViewersEmailRunResponseSchema.parse(body)).toEqual({ mode: 'render', members: [] });
    expect(runner.run).toHaveBeenCalledWith({ memberUids: ['a', 'b'], renderOnly: true });
    await controller.run({ memberUids: ['a'] });
    expect(runner.run).toHaveBeenLastCalledWith({ memberUids: ['a'], renderOnly: false });
  });

  it('is 400 for no members, more than 20, an empty uid or a non-boolean renderOnly', async () => {
    const bad = [
      undefined,
      {},
      { memberUids: [] },
      { memberUids: Array.from({ length: 21 }, (_, i) => `m${i}`) },
      { memberUids: [' '] },
      { memberUids: ['a'], renderOnly: 'yes' },
    ];
    for (const body of bad) {
      await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(runner.run).not.toHaveBeenCalled();
  });
});

describe('MemberViewersEmailJob (LAB-3547)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('runs only while ACTIVATION_M1_ENABLED is true', async () => {
    const runner = { run: jest.fn(async () => ({ mode: 'send', members: [] })) };
    const job = new MemberViewersEmailJob(runner as never);
    delete process.env.ACTIVATION_M1_ENABLED;
    await job.run();
    expect(runner.run).not.toHaveBeenCalled();
    process.env.ACTIVATION_M1_ENABLED = 'true';
    await job.run();
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it.each(['True', 'TRUE'])('runs when ACTIVATION_M1_ENABLED is %s (SSM may hold True)', async (value) => {
    const runner = { run: jest.fn(async () => ({ mode: 'send', members: [] })) };
    process.env.ACTIVATION_M1_ENABLED = value;
    await new MemberViewersEmailJob(runner as never).run();
    expect(runner.run).toHaveBeenCalledTimes(1);
    delete process.env.ACTIVATION_M1_ENABLED;
  });
});
