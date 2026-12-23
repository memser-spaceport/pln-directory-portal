// The chains below load ESM packages that this jest config cannot parse.
jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn(), get: jest.fn() } }));
jest.mock('ai', () => ({ generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  openai: Object.assign(jest.fn(), { responses: jest.fn(), tools: { webSearchPreview: jest.fn() } }),
}));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('cheerio', () => ({}));
jest.mock('open-graph-scraper', () => jest.fn());
jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }));
jest.mock('../job-openings/job-openings-query.service', () => ({ JobOpeningsQueryService: class {} }));
jest.mock('../job-openings/job-openings-referral.service', () => ({ JobOpeningsReferralService: class {} }));
jest.mock('../job-openings/job-openings-application.service', () => ({ JobOpeningsApplicationService: class {} }));
jest.mock('../job-openings/job-openings-interest.service', () => ({ JobOpeningsInterestService: class {} }));
jest.mock('../job-openings/job-openings-saved.service', () => ({ JobOpeningsSavedService: class {} }));
jest.mock('../job-openings/job-openings-for-you.service', () => ({ JobOpeningsForYouService: class {} }));
jest.mock('../job-openings/job-opening-submissions.service', () => ({ JobOpeningSubmissionsService: class {} }));

import { CACHE_MANAGER, INestApplication, Module, NotFoundException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { MembersHooksService } from './members.hooks.service';
import { MembersService } from './members.service';
import { MemberApprovalsService } from '../member-approvals/member-approvals.service';
import { JobOpeningsController } from '../job-openings/job-openings.controller';
import { JobOpeningsQueryService } from '../job-openings/job-openings-query.service';
import { JobOpeningsReferralService } from '../job-openings/job-openings-referral.service';
import { JobOpeningsApplicationService } from '../job-openings/job-openings-application.service';
import { JobOpeningsInterestService } from '../job-openings/job-openings-interest.service';
import { JobOpeningsSavedService } from '../job-openings/job-openings-saved.service';
import { JobOpeningsForYouService } from '../job-openings/job-openings-for-you.service';
import { JobOpeningSubmissionsService } from '../job-openings/job-opening-submissions.service';
import { JobOpeningsSignUpService } from '../job-openings/job-openings-sign-up.service';
import { ParticipantsRequestService } from '../participants-request/participants-request.service';
import { PartnerSignUpService } from '../partner-sign-up/partner-sign-up.service';

/** Prisma's own limit is 5 s; the same rule at a length a test can wait for. */
const TX_TIMEOUT_MS = 500;
const SLOW_MS = 1200;

type Tables = Record<string, Record<string, any>[]>;

const prismaError = (code: string, message: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(message, code, '4.4.0', meta);

/** Writes in a transaction become visible at the commit, and a commit after the time limit is refused with P2028. */
class FakePrisma {
  failCommit = false;
  tables: Tables = {
    member: [],
    memberApproval: [],
    memberApprovalEvent: [],
    team: [{ uid: 'team-1', name: 'Acme' }],
    teamMemberRole: [],
    policy: [{ uid: 'policy-1', code: 'job_aspirant' }],
    policyAssignment: [],
    permission: [{ uid: 'permission-1' }],
    memberPermissionV2: [],
  };
  private lastUid = 0;

  private client(tables: () => Tables) {
    const model = (name: string) => ({
      findUnique: async ({ where }: any) => {
        const [[key, value]] = Object.entries(where);
        if (name === 'policy' || name === 'permission') return tables()[name][0];
        return tables()[name].find((row) => row[key] === value) ?? null;
      },
      create: async ({ data }: any) => {
        if (name === 'member' && tables().member.some((row) => row.email === data.email)) {
          throw prismaError('P2002', 'Unique constraint failed', { target: ['email'] });
        }
        const row = { uid: `${name}-${++this.lastUid}`, ...data };
        tables()[name].push(row);
        return row;
      },
      update: async ({ where, data }: any) =>
        Object.assign(tables()[name].find((row) => row.uid === where.uid) as object, data),
      upsert: async ({ create }: any) => {
        tables()[name].push(create);
        return create;
      },
    });
    return Object.fromEntries(Object.keys(this.tables).map((name) => [name, model(name)]));
  }

  constructor() {
    Object.assign(
      this,
      this.client(() => this.tables)
    );
  }

  async $transaction(run: (tx: any) => Promise<unknown>) {
    const staged: Tables = JSON.parse(JSON.stringify(this.tables));
    const startedAt = Date.now();
    const result = await run(this.client(() => staged));
    if (this.failCommit || Date.now() - startedAt > TX_TIMEOUT_MS) {
      throw prismaError('P2028', 'Transaction already closed: A commit cannot be executed on a closed transaction.');
    }
    this.tables = staged;
    return result;
  }
}

const slowly = () => new Promise<void>((resolve) => setTimeout(resolve, SLOW_MS).unref());
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const EMAIL = 'ada@example.com';
const BODY = { name: 'Ada Lovelace', email: EMAIL, linkedinHandler: 'ada', role: 'Engineer' };

/** The four steps after a sign-up. Each is a mock of the service that makes the outside call. */
const STEPS = ['reset', 'revalidate', 'airtable', 'analytics'] as const;

function setup() {
  const prisma = new FakePrisma();
  const steps = {
    reset: jest.fn().mockResolvedValue(undefined),
    revalidate: jest.fn().mockResolvedValue(undefined),
    airtable: jest.fn().mockResolvedValue(undefined),
    analytics: jest.fn().mockResolvedValue(undefined),
  };
  const logger = { info: jest.fn(), error: jest.fn() };
  const hooks: any = Object.create(MembersHooksService.prototype);
  Object.assign(hooks, {
    cacheService: { reset: steps.reset },
    huskyRevalidationService: { triggerHuskyRevalidation: steps.revalidate },
    forestadminService: { triggerAirtableSync: steps.airtable },
    analyticsService: { trackEvent: steps.analytics },
    logger,
  });
  const members: any = Object.create(MembersService.prototype);
  Object.assign(members, {
    prisma,
    logger,
    membersHooksService: hooks,
    memberApprovalsService: new MemberApprovalsService(prisma as any, {} as any),
    teamService: {
      findTeamByUid: async (uid: string) => {
        const team = prisma.tables.team.find((row) => row.uid === uid);
        if (!team) throw new NotFoundException();
        return team;
      },
      findTeamByName: jest.fn().mockRejectedValue(new NotFoundException()),
    },
  });
  const telegram = {
    notifySignUp: jest.fn().mockResolvedValue(undefined),
    notifyJobAspirantSignUp: jest.fn().mockResolvedValue(undefined),
  };
  const jobBoard = new JobOpeningsSignUpService(members, prisma as any, telegram as any);
  const participants: any = Object.create(ParticipantsRequestService.prototype);
  Object.assign(participants, { membersService: members, logger, memberSignUpNotifications: telegram });
  const partner = new PartnerSignUpService(members, prisma as any, telegram as any);
  return { prisma, steps, logger, telegram, members, jobBoard, participants, partner };
}

type Setup = ReturnType<typeof setup>;

describe('sign-up: follow-up steps run after the member is saved (LAB-3781)', () => {
  let t: Setup;
  let app: INestApplication;
  let url: string;

  beforeEach(async () => {
    t = setup();
    const stubs = [
      JobOpeningsQueryService,
      JobOpeningsReferralService,
      JobOpeningsApplicationService,
      JobOpeningsInterestService,
      JobOpeningsSavedService,
      JobOpeningsForYouService,
      JobOpeningSubmissionsService,
      CACHE_MANAGER,
    ];
    class TestModule {}
    Module({
      controllers: [JobOpeningsController],
      providers: [
        ...stubs.map((provide) => ({ provide, useValue: {} })),
        { provide: JobOpeningsSignUpService, useValue: t.jobBoard },
      ],
    })(TestModule);
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  let releaseHangingStep: () => void = () => undefined;

  afterEach(async () => {
    releaseHangingStep();
    await app.close();
  });

  /** The time limit makes a sign-up that waits for a hanging step fail here, instead of blocking the run. */
  const signUp = (body: Record<string, unknown> = BODY) =>
    request(url).post('/v1/job-openings/sign-up').timeout(5000).send(body);
  const savedMembers = () => t.prisma.tables.member.map((row) => row.email);

  it.each(STEPS)(
    'answers 201 and keeps the member when the %s step is slower than the transaction limit',
    async (step) => {
      t.steps[step].mockImplementation(slowly);
      const startedAt = Date.now();

      const response = await signUp();

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ uid: t.prisma.tables.member[0].uid });
      expect(savedMembers()).toEqual([EMAIL]);
      expect(Date.now() - startedAt).toBeLessThan(SLOW_MS);
    }
  );

  it.each(STEPS)('answers 201, logs the step and runs the others when the %s step fails', async (step) => {
    t.steps[step].mockRejectedValue(
      Object.assign(new Error(`cannot reach host for ${EMAIL}`), { code: 'ECONNREFUSED' })
    );

    const response = await signUp();
    await settle();

    expect(response.status).toBe(201);
    expect(savedMembers()).toEqual([EMAIL]);
    for (const name of STEPS) expect(t.steps[name]).toHaveBeenCalledTimes(1);
    expect(t.logger.error).toHaveBeenCalledTimes(1);
    const line = t.logger.error.mock.calls[0][0];
    expect(line).toContain(t.prisma.tables.member[0].uid);
    expect(line).toContain('ECONNREFUSED');
    expect(JSON.stringify(t.logger.error.mock.calls)).not.toMatch(/ada/i);
  });

  it('logs a step that throws before it returns a promise', async () => {
    t.steps.airtable.mockImplementation(() => {
      throw new Error('no key');
    });

    expect((await signUp()).status).toBe(201);
    await settle();
    expect(t.logger.error).toHaveBeenCalledTimes(1);
  });

  it('logs a step that hangs, without waiting for it', async () => {
    const timers = jest.spyOn(global, 'setTimeout');
    t.steps.reset.mockReturnValue(new Promise<void>((resolve) => (releaseHangingStep = resolve)));

    expect((await signUp()).status).toBe(201);
    await settle();
    const { uid } = t.prisma.tables.member[0];
    // Four slow-step timers, one per step. Only the one of the hanging step is still armed.
    const slowTimers = timers.mock.calls
      .map(([run, ms], index) => ({ run, ms, timer: timers.mock.results[index].value }))
      .filter(({ ms }) => ms === 10_000);
    timers.mockRestore();
    const armed = slowTimers.filter(({ timer }) => !timer._destroyed);
    expect([slowTimers.length, armed.length]).toEqual([4, 1]);
    expect(t.logger.error).not.toHaveBeenCalled();

    (armed[0].run as () => void)();
    clearTimeout(armed[0].timer);
    expect(t.logger.error.mock.calls).toEqual([[`Member create follow-up is slow: step=cache reset memberUid=${uid}`]]);
  });

  it('starts each step once, when the member, the role and the team are already saved', async () => {
    const seen: unknown[] = [];
    for (const name of STEPS) {
      t.steps[name].mockImplementation(async () => {
        const [member] = t.prisma.tables.member;
        seen.push([name, member?.role, t.prisma.tables.teamMemberRole.length]);
      });
    }

    expect((await signUp({ ...BODY, team: { uid: 'team-1' } })).status).toBe(201);
    await settle();

    expect(seen.sort()).toEqual(STEPS.map((name) => [name, 'Engineer', 1]).sort());
    const { uid } = t.prisma.tables.member[0];
    expect(t.steps.reset).toHaveBeenCalledWith({ service: 'members' });
    expect(t.steps.revalidate).toHaveBeenCalledWith('members', uid, 'CREATE');
    expect(t.steps.analytics.mock.calls[0][0]).toMatchObject({ distinctId: EMAIL, properties: { uid, email: EMAIL } });
  });

  it('saves nothing and starts no step when the commit fails', async () => {
    t.prisma.failCommit = true;

    expect((await signUp()).status).toBe(500);
    await settle();

    expect(savedMembers()).toEqual([]);
    expect(t.prisma.tables.memberApproval).toEqual([]);
    for (const name of STEPS) expect(t.steps[name]).not.toHaveBeenCalled();
    expect(t.telegram.notifySignUp).not.toHaveBeenCalled();
  });

  it('refuses a second sign-up with the same email and starts no step for it', async () => {
    expect((await signUp()).status).toBe(201);
    expect((await signUp()).status).toBe(409);
    await settle();

    expect(savedMembers()).toEqual([EMAIL]);
    for (const name of STEPS) expect(t.steps[name]).toHaveBeenCalledTimes(1);
  });

  it('saves no member when the team cannot be attached, so the same email can sign up again', async () => {
    expect((await signUp({ ...BODY, team: { uid: 'gone' } })).status).toBe(404);
    await settle();
    expect(savedMembers()).toEqual([]);
    for (const name of STEPS) expect(t.steps[name]).not.toHaveBeenCalled();

    expect((await signUp({ ...BODY, team: { uid: 'team-1' } })).status).toBe(201);
    expect(savedMembers()).toEqual([EMAIL]);
  });

  it.each<[string, (s: Setup) => Promise<unknown>]>([
    [
      'POST /v1/participants-request/member',
      (s) => s.participants.handleMemberRequest({ newData: { name: 'Ada', email: EMAIL } }),
    ],
    [
      'the legacy POST /v1/participants-request',
      (s) =>
        s.participants.processImmediateRequest({ participantType: 'MEMBER', newData: { name: 'Ada', email: EMAIL } }),
    ],
    [
      'the partner sign-up',
      (s) => s.partner.signUp({ partner: 'neuro-atlas', name: 'Ada', email: EMAIL, agreed: true } as any),
    ],
  ])('keeps the member and runs each step once on %s, with a slow and a failing step', async (_, run) => {
    t.steps.reset.mockImplementation(slowly);
    t.steps.airtable.mockRejectedValue(new Error('down'));

    await expect(run(t)).resolves.toMatchObject({ uid: expect.any(String) });
    await settle();

    expect(savedMembers()).toEqual([EMAIL]);
    for (const name of STEPS) expect(t.steps[name]).toHaveBeenCalledTimes(1);
    expect(t.telegram.notifySignUp).toHaveBeenCalledTimes(1);
  });
});
