// The `ai` packages ship ESM that this jest config cannot load, and the real services reach them.
jest.mock('ai', () => ({ generateObject: jest.fn(), generateText: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ openai: { responses: jest.fn() } }));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('../shared/ai-provider.service', () => ({ AiProviderService: class AiProviderService {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class PrismaService {} }));
jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));
jest.mock('../members/investor-profile.service', () => ({ InvestorProfileService: class {} }));
jest.mock('../participants-request/participants-request.service', () => ({ ParticipantsRequestService: class {} }));
jest.mock('../analytics/service/analytics.service', () => ({ AnalyticsService: class AnalyticsService {} }));
jest.mock('../husky/husky-revalidation.service', () => ({ HuskyRevalidationService: class {} }));
jest.mock('../utils/forest-admin/forest-admin.service', () => ({ ForestAdminService: class ForestAdminService {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class CacheService {} }));
jest.mock('../utils/aws/aws.service', () => ({ AwsService: class AwsService {} }));
jest.mock('../utils/location-transfer/location-transfer.service', () => ({ LocationTransferService: class {} }));
jest.mock('../guards/user-token-validation.guard', () => ({ UserTokenValidation: class {} }));
jest.mock('../guards/auth.guard', () => ({ AuthGuard: class {} }));
jest.mock('../guards/user-access-token-validate.guard', () => ({ UserAccessTokenValidateGuard: class {} }));
jest.mock('../guards/user-token-check.guard', () => ({ OptionalUserTokenCheckGuard: class {} }));
jest.mock('../guards/service-auth.guard', () => ({ ServiceAuthGuard: class {} }));
jest.mock('../interceptors/verified-member.interceptor', () => ({ IsVerifiedMemberInterceptor: class {} }));
jest.mock('../member-cv-imports/member-cv-pdf.util', () => ({
  ...jest.requireActual('../member-cv-imports/member-cv-pdf.util'),
  extractPdfText: jest.fn().mockResolvedValue('Backend engineer at Larkfield Payments'),
}));

import { INestApplicationContext, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { MemberCvImportStatus } from '@prisma/client';
import { generateObject } from 'ai';
import { MemberController } from '../members/members.controller';
import { MembersHooksService } from '../members/members.hooks.service';
import { CandidatePoolService } from '../candidate-pool/candidate-pool.service';
import { MemberCvImportsService } from '../member-cv-imports/member-cv-imports.service';
import { MemberExperiencesService } from '../member-experiences/member-experiences.service';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { AiProviderService } from '../shared/ai-provider.service';
import { PrismaService } from '../shared/prisma.service';
import { CANDIDATE_SUMMARY_PROMPT_VERSION } from './candidate-ai-summaries.constants';
import { CandidateAiSummariesService } from './candidate-ai-summaries.service';
import { CandidateAiSummariesTriggers } from './candidate-ai-summaries.triggers';
import { buildSummaryInput, SummaryMember } from './summary-input';

type Row = Record<string, any>;

const generateObjectMock = generateObject as unknown as jest.Mock;
const realSetImmediate = global.setImmediate;
const ADMIN = { uid: 'admin', email: 'admin@example.com', isDirectoryAdmin: true, memberRoles: [] };
const PDF = Buffer.from('%PDF-1.4\nbody');
const PDF_FILE = { buffer: PDF, mimetype: 'application/pdf', originalname: 'cv.pdf', size: PDF.length };
const PARSED = {
  role: 'Backend Engineer',
  location: '',
  skills: ['Go'],
  experiences: [
    {
      title: 'Backend Engineer',
      company: 'Larkfield Payments',
      location: '',
      startDate: '2020-01',
      endDate: '',
      isCurrent: true,
      description: 'Works on the ledger.',
    },
  ],
};
const SUMMARY = {
  brief: 'Backend engineer who writes payment services in Go.',
  points: ['Works on the ledger at Larkfield Payments.'],
};

/** A Job Aspirant with a bio, so a summary is due as soon as the flag is on. */
const candidate = (uid: string): Row => ({
  uid,
  name: 'Tomasz Wrzesniak',
  email: `${uid}@example.com`,
  bio: '<p>I write payment services in Go.</p>',
  deletedAt: null,
  jobSearchStatus: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  skills: [],
  customSkills: [],
  image: null,
  location: null,
  memberApproval: { state: 'APPROVED' },
  policyAssignmentsV2: [{ policy: { code: 'job_aspirant' } }],
});

const cvRow = (): Row => ({
  uid: 'cv-1',
  memberUid: 'm1',
  status: MemberCvImportStatus.SUCCEEDED,
  s3Bucket: 'bucket',
  s3Key: 'cvs/cv-1.pdf',
  originalFilename: 'cv.pdf',
  uploadedAt: new Date('2026-02-01T00:00:00.000Z'),
  updatedAt: new Date('2026-02-01T00:00:00.000Z'),
  payload: PARSED,
});

const experienceRow = (): Row => ({
  uid: 'e1',
  memberUid: 'm1',
  title: 'Engineer',
  company: 'Larkfield Payments',
  description: null,
  startDate: new Date('2020-01-01T00:00:00.000Z'),
  endDate: null,
  isModifiedByUser: true,
  isCurrent: true,
});

/** A finished summary of the present bio and experience: the list would show it if the flag were on. */
function readySummary(of: Row): Row {
  const experiences = [experienceRow()].filter(({ memberUid }) => memberUid === of.uid);
  const { input } = buildSummaryInput({ ...of, experiences, cvImport: null } as unknown as SummaryMember, new Date());
  if (!input) throw new Error('the fixture has no source');
  return {
    memberUid: of.uid,
    source: input.source,
    status: 'READY',
    inputHash: input.inputHash,
    promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
    brief: 'The brief that is stored.',
    points: [],
  };
}

/**
 * The real triggers, sweep cron and summaries service in a started Nest app, with the real services that save a member,
 * an experience and a CV on the same event emitter. Only the database, the model and outside services are fakes.
 */
async function start(tables: { cvs?: Row[]; summaries?: Row[]; members?: Row[] } = {}) {
  const db = new InMemoryPrisma({
    member: tables.members ?? [candidate('m1')],
    memberExperience: [experienceRow()],
    memberCvImport: tables.cvs ?? [],
    memberAiSummary: tables.summaries ?? [],
    memberAiSummaryCall: [],
  });
  const base = db.client() as any;
  const withDelete = (model: string) => ({
    ...db.delegate(model),
    delete: async ({ where }: Row) => {
      const [row] = db.findMany(model, { where });
      db.deleteMany(model, { where });
      return row;
    },
  });
  const prisma: any = {
    ...base,
    memberExperience: {
      ...withDelete('memberExperience'),
      create: async ({ data: { member, ...data } }: Row) =>
        db.create('memberExperience', { data: { ...data, memberUid: member.connect.uid } }),
    },
    memberCvImport: withDelete('memberCvImport'),
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
  };
  // Every write that could make or change a row of the two tables.
  const writes = ['memberAiSummary', 'memberAiSummaryCall'].flatMap((model) =>
    ['create', 'createMany', 'update', 'updateMany', 'upsert'].map((method) => jest.spyOn(prisma[model], method))
  );
  const summaryProvider = {
    getResponsesModel: jest.fn(() => ({ doGenerate: jest.fn() })),
    getModelName: jest.fn(() => 'model-1'),
  };

  class TestModule {}
  const app: INestApplicationContext = await NestFactory.createApplicationContext(
    {
      module: TestModule,
      imports: [EventEmitterModule.forRoot(), ScheduleModule.forRoot()],
      providers: [
        CandidateAiSummariesService,
        CandidateAiSummariesTriggers,
        { provide: PrismaService, useValue: prisma },
        { provide: AiProviderService, useValue: summaryProvider },
      ],
    },
    { logger: false, abortOnError: false }
  );
  // Only the clock is faked from here on: the 30 s wait after an edit.
  jest.useFakeTimers('modern');
  global.setImmediate = realSetImmediate;

  const emitter = app.get(EventEmitter2);
  const cacheService = { reset: jest.fn().mockResolvedValue(undefined) };
  const membersService = {
    findMemberByEmail: jest.fn().mockResolvedValue(ADMIN),
    updateMemberByUid: async (uid: string, data: Row) => db.update('member', { where: { uid }, data }),
  };
  const awsService = {
    uploadFileToS3: jest.fn().mockResolvedValue({}),
    deleteObjectFromS3: jest.fn().mockResolvedValue(undefined),
  };
  const services = {
    members: new MemberController(
      membersService as any,
      {} as any,
      { info: jest.fn(), error: jest.fn() } as any,
      {} as any,
      { memberEdited: jest.fn() } as any,
      emitter
    ),
    hooks: new MembersHooksService(
      { trackEvent: jest.fn() } as any,
      cacheService as any,
      { triggerHuskyRevalidation: jest.fn() } as any,
      { triggerAirtableSync: jest.fn() } as any,
      emitter,
      { error: jest.fn() } as any
    ),
    experiences: new MemberExperiencesService(
      prisma,
      { error: jest.fn() } as any,
      {} as any,
      cacheService as any,
      membersService as any,
      emitter
    ),
    cvs: new MemberCvImportsService(
      prisma,
      awsService as any,
      { getResponsesModel: () => ({ modelId: 'cv-parse-model' }), getModelName: () => 'model-1' } as any,
      membersService as any,
      {} as any,
      cacheService as any,
      {} as any,
      emitter
    ),
    pool: new CandidatePoolService(
      prisma,
      membersService as any,
      awsService as any,
      {} as any,
      {} as any,
      { hasPermission: async () => ({ allowed: false }) } as any
    ),
  };
  const sweepTick = () => app.get(SchedulerRegistry).getCronJob('candidate-ai-summaries-sweep').fireOnTick();
  /** Lets a parse end, then every wait of an edit, then the run it started. */
  const settle = async () => {
    for (let round = 0; round < 3; round += 1) {
      for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => realSetImmediate(resolve));
      jest.advanceTimersByTime(60_000);
    }
  };
  /** Model calls that are not the CV parse, which runs whatever the flag says. */
  const summaryCalls = () =>
    generateObjectMock.mock.calls.filter(([request]) => request.model.modelId !== 'cv-parse-model');
  return { app, db, services, sweepTick, settle, writes, summaryProvider, summaryCalls };
}

type Started = Awaited<ReturnType<typeof start>>;
type Action = [string, { cvs?: Row[] }, (started: Started) => unknown];

const ACTIONS: Action[] = [
  [
    'a member saves the profile',
    {},
    ({ services }) => services.members.updateMemberByUid('m1', { bio: 'I write ledgers in Go.' }, { userEmail: 'x' }),
  ],
  [
    'the shared step after an admin, MCP or full profile save',
    {},
    ({ services }) => services.hooks.postUpdateActions({ uid: 'm1' } as any, 'x'),
  ],
  [
    'an experience is added',
    {},
    ({ services }) =>
      services.experiences.create({ memberUid: 'm1', title: 'Lead', company: 'Acme', startDate: new Date() } as any),
  ],
  ['an experience is edited', {}, ({ services }) => services.experiences.update('e1', { title: 'Lead' } as any, 'x')],
  ['an experience is removed', {}, ({ services }) => services.experiences.remove('e1')],
  ['a CV is imported', {}, ({ services }) => services.cvs.upload('m1', PDF_FILE as any, 'x')],
  ['a CV is replaced', { cvs: [cvRow()] }, ({ services }) => services.cvs.upload('m1', PDF_FILE as any, 'x')],
  ['a CV is removed', { cvs: [cvRow()] }, ({ services }) => services.cvs.remove('m1', 'x')],
  ['the sweep ticks', {}, ({ sweepTick }) => sweepTick()],
];

describe('the AI summaries behind the flag and the member list, in a started app', () => {
  const saved = { ...process.env };
  let started: Started | undefined;
  let logged: jest.SpyInstance;
  const startLines = () =>
    logged.mock.calls.map(([, text]) => text).filter((text) => /^candidate AI summaries:/.test(text));

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    process.env.AWS_S3_UPLOAD_BUCKET_NAME = 'bucket';
    delete process.env.CANDIDATE_AI_SUMMARIES_ENABLED;
    delete process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS;
    generateObjectMock.mockReset().mockImplementation(async ({ model }) => ({
      object: model.modelId === 'cv-parse-model' ? PARSED : SUMMARY,
      usage: { promptTokens: 900, completionTokens: 60 },
    }));
  });
  afterEach(async () => {
    jest.useRealTimers();
    await started?.app.close();
    started = undefined;
    logged.mockRestore();
    process.env = { ...saved };
  });

  describe.each([
    ['the flag is unset', undefined, 'all', 'off'],
    ['the flag is false', 'false', 'all', 'off'],
    ['the flag is on and the list is unset', 'true', undefined, 'on, 0 members'],
    ['the flag is on and the list is empty', 'true', '', 'on, 0 members'],
    ['the flag is on and the list has only spaces and commas', 'true', ' , ,, ', 'on, 0 members'],
  ])('%s', (_state, flag, list, startLine) => {
    beforeEach(() => {
      if (flag !== undefined) process.env.CANDIDATE_AI_SUMMARIES_ENABLED = flag;
      if (list !== undefined) process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = list;
    });

    it('the start makes no model call and writes no row', async () => {
      started = await start();
      expect(startLines()).toEqual([`candidate AI summaries: ${startLine}`]);
      await started.settle();
      expect(started.summaryCalls()).toEqual([]);
      expect(started.summaryProvider.getResponsesModel).not.toHaveBeenCalled();
      started.writes.forEach((write) => expect(write).not.toHaveBeenCalled());
    });

    it.each(ACTIONS)('no model call and no row when %s', async (_label, tables, act) => {
      started = await start(tables);
      await act(started);
      await started.settle();
      expect(started.summaryCalls()).toEqual([]);
      expect(started.summaryProvider.getResponsesModel).not.toHaveBeenCalled();
      started.writes.forEach((write) => expect(write).not.toHaveBeenCalled());
      expect(started.db.all('memberAiSummary')).toEqual([]);
      expect(started.db.all('memberAiSummaryCall')).toEqual([]);
    });

    it('the list has `aiSummary: null` for every candidate, also with a finished summary stored', async () => {
      const members = [candidate('m1'), candidate('m2'), candidate('m3')];
      started = await start({ members, summaries: [readySummary(members[0]), readySummary(members[1])] });
      const { candidates } = await started.services.pool.list(ADMIN.email);
      expect(candidates.map(({ uid, aiSummary }) => [uid, aiSummary]).sort()).toEqual([
        ['m1', null],
        ['m2', null],
        ['m3', null],
      ]);
      expect(started.db.all('memberAiSummary')).toHaveLength(2);
    });
  });

  // The same steps for a member in scope: without this, the tests above could pass because nothing is wired.
  describe.each([
    ['all', 'on, all'],
    [' ALL ', 'on, all'],
    [' m1 ,, no-such-member , m2,m1,', 'on, 3 members'],
  ])('the flag is on and the list is %p', (list, startLine) => {
    beforeEach(() => {
      process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
      process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = list;
    });

    it('says so once at the start, with no uid', async () => {
      started = await start();
      expect(startLines()).toEqual([`candidate AI summaries: ${startLine}`]);
    });

    it.each(ACTIONS)('one model call and one row when %s', async (_label, tables, act) => {
      started = await start(tables);
      await act(started);
      await started.settle();
      expect(started.summaryCalls()).toHaveLength(1);
      expect(started.db.all('memberAiSummary')).toMatchObject([{ memberUid: 'm1', status: 'READY' }]);
      expect(started.db.all('memberAiSummaryCall')).toHaveLength(1);
    });

    it('the list shows the stored summaries', async () => {
      const members = [candidate('m1'), candidate('m2')];
      started = await start({ members, summaries: members.map(readySummary) });
      const { candidates } = await started.services.pool.list(ADMIN.email);
      expect(candidates.map(({ uid, aiSummary }) => [uid, aiSummary?.brief]).sort()).toEqual([
        ['m1', 'The brief that is stored.'],
        ['m2', 'The brief that is stored.'],
      ]);
    });
  });

  describe('the flag is on and the list has another member', () => {
    beforeEach(() => {
      process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
      process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'm2';
    });

    it.each(ACTIONS)('no model call for a member who is not on it when %s', async (_label, tables, act) => {
      started = await start(tables);
      await act(started);
      await started.settle();
      expect(started.summaryCalls()).toEqual([]);
      started.writes.forEach((write) => expect(write).not.toHaveBeenCalled());
    });

    it('the sweep runs only the member on it', async () => {
      started = await start({ members: [candidate('m1'), candidate('m2')] });
      started.sweepTick();
      await started.settle();
      expect(started.summaryCalls()).toHaveLength(1);
      expect(started.db.all('memberAiSummary').map(({ memberUid }) => memberUid)).toEqual(['m2']);
    });

    it('the list hides the stored summary of the others', async () => {
      const members = [candidate('m1'), candidate('m2')];
      started = await start({ members, summaries: members.map(readySummary) });
      const { candidates } = await started.services.pool.list(ADMIN.email);
      expect(candidates.map(({ uid, aiSummary }) => [uid, aiSummary?.brief ?? null]).sort()).toEqual([
        ['m1', null],
        ['m2', 'The brief that is stored.'],
      ]);
    });
  });

  it('`all` inside a list is an unknown uid, not everyone', async () => {
    process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
    process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'all, m2';
    started = await start();
    started.sweepTick();
    await started.settle();
    expect(started.summaryCalls()).toEqual([]);
  });

  it('a new CV: the summary of the old one is gone before the new one is parsed, and is never listed again', async () => {
    process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
    process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'm1';
    started = await start({ cvs: [cvRow()] });
    const { db, services, sweepTick, settle } = started;
    const listed = async () => (await services.pool.list(ADMIN.email)).candidates[0].aiSummary?.brief ?? null;
    sweepTick();
    await settle();
    expect(await listed()).toBe(SUMMARY.brief);
    const oldHash = db.all('memberAiSummary')[0].inputHash;

    const next = { ...PARSED, role: 'Compiler Engineer', skills: ['Rust'] };
    const nextBrief = 'Engineer who writes compilers in Rust.';
    const during: unknown[] = [];
    generateObjectMock.mockImplementation(async ({ model }) => {
      const isParse = model.modelId === 'cv-parse-model';
      during.push([isParse ? 'parse' : 'summary', db.all('memberAiSummary').map(({ brief }) => brief), await listed()]);
      return { object: isParse ? next : { brief: nextBrief, points: SUMMARY.points }, usage: {} };
    });
    await services.cvs.upload('m1', PDF_FILE as any, 'x');
    await settle();
    expect(during).toEqual([
      ['parse', [], null],
      ['summary', [null], null],
    ]);
    expect(await listed()).toBe(nextBrief);
    expect(db.all('memberAiSummary')[0].inputHash).not.toBe(oldHash);
  });
});
