jest.mock('ai', () => ({ generateObject: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ openai: { responses: jest.fn() } }));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('./member-cv-pdf.util', () => ({ extractPdfText: jest.fn(), assertPdfFile: jest.fn() }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class CacheService {} }));
jest.mock('../utils/location-transfer/location-transfer.service', () => ({
  LocationTransferService: class LocationTransferService {},
}));
jest.mock('../utils/aws/aws.service', () => ({ AwsService: class AwsService {} }));
jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class PrismaService {} }));
jest.mock('../shared/ai-provider.service', () => ({ AiProviderService: class AiProviderService {} }));

import { ForbiddenException, Logger } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { generateObject } from 'ai';
import { CvReparseRequestSchema, CvReparseResponseSchema } from 'libs/contracts/src/schema/member-cv-reparse';
import { CANDIDATE_SUMMARY_SOURCE_CHANGED } from '../candidate-ai-summaries/candidate-ai-summaries.events';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import { MemberCvImportsService } from './member-cv-imports.service';
import { extractPdfText } from './member-cv-pdf.util';
import { MemberCvReparseController } from './member-cv-reparse.controller';
import { MemberCvReparseService } from './member-cv-reparse.service';

const generateObjectMock = generateObject as unknown as jest.Mock;
const extractPdfTextMock = extractPdfText as jest.Mock;

const START = new Date('2026-12-23T10:00:00Z');
// Made-up people and companies only.
const CV_TEXT = 'Ada Example\nExperience\nGardener, Made Up Gardens\nOct 2021 - Present\nLooks after invented roses.';
const JOB = {
  title: 'Gardener',
  company: 'Made Up Gardens',
  description: null,
  startDate: '2021-10',
  endDate: null,
  isCurrent: true,
  location: null,
};
const EMPTY = { role: null, location: null, skills: [], experiences: [] };
const FOUND = { object: { ...EMPTY, experiences: [JOB] }, finishReason: 'stop' };
const NO_JOBS = { object: EMPTY, finishReason: 'stop' };
const named = (name: string, extra: object = {}) => Object.assign(new Error(`${name}: ${CV_TEXT}`), { name, ...extra });
const unavailable = () => named('AI_APICallError', { isRetryable: true, statusCode: 503 });
const rejectedRequest = () => named('AI_APICallError', { isRetryable: false, statusCode: 400 });
const invalidAnswer = () => named('AI_NoObjectGeneratedError', { text: CV_TEXT });

describe('the re-read of stored CVs (LAB-3784)', () => {
  let db: InMemoryPrisma;
  let emit: jest.Mock;
  let aws: Record<'getObjectBuffer' | 'checkObjectExists' | 'uploadFileToS3' | 'deleteObjectFromS3', jest.Mock>;
  let imports: MemberCvImportsService;
  let service: MemberCvReparseService;
  let controller: MemberCvReparseController;
  let logs: jest.SpyInstance[];

  /** `ada`: the import `cv-ada` of a live member. A later one in the list has a later `updatedAt`. */
  const cv = (name: string, extra: object = {}, member: object = {}) => ({ name, extra, member });
  const setUp = (cvs: ReturnType<typeof cv>[]) => {
    db = new InMemoryPrisma({
      member: [
        { uid: 'admin', email: 'admin@example.com' },
        ...cvs.map(({ name, member }) => ({ uid: name, name: `Name of ${name}`, deletedAt: null, ...member })),
      ],
      memberApproval: [],
      memberAiSummary: [],
      memberCvImport: cvs.map(({ name, extra }, index) => ({
        id: index + 1,
        uid: `cv-${name}`,
        memberUid: name,
        status: 'NOTHING_FOUND',
        originalFilename: `${name}-secret.pdf`,
        s3Bucket: 'bucket',
        s3Key: `cvs/${name}.pdf`,
        uploadedAt: new Date('2026-11-01T00:00:00Z'),
        updatedAt: new Date(Date.UTC(2026, 10, 1, 0, index)),
        payload: null,
        errorCode: null,
        errorMessage: null,
        reparsedAt: null,
        ...extra,
      })),
    });
    const prisma = db.client() as any;
    prisma.memberCvImport.delete = async (args: any) => db.deleteMany('memberCvImport', args);
    const members = {
      findMemberByEmail: async (email: string) =>
        ({
          'admin@example.com': { uid: 'admin', isDirectoryAdmin: true },
          'ada@example.com': { uid: 'ada', isDirectoryAdmin: false, leadingTeams: ['team-1'] },
        }[email] ?? null),
    };
    imports = new MemberCvImportsService(
      prisma,
      aws as never,
      { getResponsesModel: () => ({ doGenerate: jest.fn() }), getModelName: () => 'gemini-test' } as never,
      members as never,
      {} as never,
      {} as never,
      {} as never,
      { emit } as never
    );
    service = new MemberCvReparseService(prisma, aws as never, members as never, imports);
    controller = new MemberCvReparseController(service);
  };
  const stored = (name: string) => db.all('memberCvImport').find((row) => row.memberUid === name) as any;
  const snapshot = () => JSON.stringify(db.all('memberCvImport'));

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers('modern').setSystemTime(START);
    emit = jest.fn();
    aws = {
      getObjectBuffer: jest.fn(async () => Buffer.from('%PDF')),
      checkObjectExists: jest.fn(async () => true),
      uploadFileToS3: jest.fn(async () => ({})),
      deleteObjectFromS3: jest.fn(async () => undefined),
    };
    process.env.AWS_S3_UPLOAD_BUCKET_NAME = 'bucket';
    extractPdfTextMock.mockResolvedValue(CV_TEXT);
    generateObjectMock.mockResolvedValue(FOUND);
    logs = (['log', 'warn', 'error'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation());
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** Lets the work go on to its end, a quarter of a second of fake time after another. */
  const finish = async <T>(work: Promise<T>): Promise<T> => {
    let ended = false;
    work.then(
      () => (ended = true),
      () => (ended = true)
    );
    for (let step = 0; step < 1200; step++) {
      for (let i = 0; i < 60; i++) await Promise.resolve();
      if (ended) return work;
      jest.advanceTimersByTime(250);
    }
    throw new Error('The work did not end in 300 seconds');
  };
  const call = (body: unknown, userEmail: string | undefined = 'admin@example.com') =>
    controller.run({ userEmail }, body) as Promise<any>;
  const run = async (body: object = {}) => {
    const answer = await finish(call({ dryRun: false, memberUids: 'all', ...body }));
    expect(CvReparseResponseSchema.safeParse(answer).success).toBe(true);
    return answer;
  };
  const seconds = () => (Date.now() - START.getTime()) / 1000;
  const takes =
    (ms: number, result: unknown) =>
    async ({ abortSignal }: { abortSignal: AbortSignal }) => {
      await new Promise<void>((resolve, reject) => {
        abortSignal.addEventListener('abort', () => reject(named('AbortError')));
        if (Number.isFinite(ms)) setTimeout(resolve, ms);
      });
      if (result instanceof Error) throw result;
      return result;
    };
  const hang = takes(Infinity, null);

  describe('who and what', () => {
    beforeEach(() => setUp([cv('ada')]));

    it.each([['ada@example.com'], ['nobody@example.com'], ['']])('answers 403 to %p', async (email) => {
      const before = snapshot();
      await expect(call({ dryRun: false, memberUids: 'all' }, email)).rejects.toBeInstanceOf(ForbiddenException);
      // Also when the body is wrong: the rule on the body is not told.
      await expect(call({ dryRun: false }, email)).rejects.toBeInstanceOf(ForbiddenException);
      expect(snapshot()).toBe(before);
      expect(generateObjectMock).not.toHaveBeenCalled();
    });

    it.each([
      [{ dryRun: false }, /memberUids/],
      [{ dryRun: false, memberUids: [] }, /memberUids/],
      [{ dryRun: false, memberUids: null }, /memberUids/],
      [{ dryRun: false, memberUids: 'ALL' }, /memberUids/],
      [{ dryRun: false, memberUids: [' '] }, /memberUids/],
      [{ dryRun: false, memberUids: 'all', batchSize: 6 }, /batchSize/],
      [{ dryRun: false, memberUids: 'all', batchSize: 0 }, /batchSize/],
      [{ dryRun: 'false', memberUids: 'all' }, /dryRun/],
      [{ dryRun: false, memberUids: 'all', retryClaimed: true }, /retryClaimed/],
      [{ memberUids: ['ada'], retryClaimed: true }, /retryClaimed/],
      [{ dryRun: false, memberUids: 'all', limit: 1 }, /no other keys/],
    ])('answers 400 to %j', async (body, message) => {
      const before = snapshot();
      await expect(call(body)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(message) });
      expect(snapshot()).toBe(before);
      expect(generateObjectMock).not.toHaveBeenCalled();
    });

    it('checks the session token', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, MemberCvReparseController.prototype.run)).toEqual([
        UserTokenValidation,
      ]);
    });

    it('reads 3 CVs per call unless the body says otherwise', () => {
      expect(CvReparseRequestSchema.parse({})).toEqual({ dryRun: true, batchSize: 3, retryClaimed: false });
      expect(CvReparseRequestSchema.parse({ batchSize: 5 }).batchSize).toBe(5);
    });
  });

  describe('which CVs', () => {
    const claimedAt = new Date('2026-12-20T00:00:00Z');
    beforeEach(() => {
      setUp([
        cv('nothing'),
        cv('failed', { status: 'FAILED', errorCode: 'PARSE_FAILED' }),
        cv('unreadable', { status: 'FAILED', errorCode: 'UNREADABLE_PDF' }),
        cv('succeeded', { status: 'SUCCEEDED' }),
        cv('processing', { status: 'PROCESSING' }),
        cv('claimed', { reparsedAt: claimedAt }),
        cv('deleted', {}, { deletedAt: claimedAt }),
        cv('old-rejected', {}, { accessLevel: 'Rejected' }),
        cv('rejected', {}, { memberApproval: { state: 'REJECTED' } }),
        cv('missing'),
      ]);
      aws.checkObjectExists.mockImplementation(async (_bucket, key) => key !== 'cvs/missing.pdf');
      aws.getObjectBuffer.mockImplementation(async (_bucket, key) =>
        key === 'cvs/missing.pdf' ? null : Buffer.from('%PDF')
      );
    });

    it.each([[undefined], [{}], [{ dryRun: true, memberUids: 'all' }]])(
      'a dry run counts them and changes nothing: %j',
      async (body) => {
        const before = snapshot();
        const answer = await finish(call(body));
        expect(CvReparseResponseSchema.safeParse(answer).success).toBe(true);
        expect(answer).toEqual({
          dryRun: true,
          toRead: { total: 2, nothingFound: 1, parseFailed: 1, memberUids: ['nothing', 'failed'] },
          skipped: { deletedMember: 1, rejectedMember: 2, fileMissing: 1 },
          fileNotChecked: 0,
          alreadyReread: { total: 1, memberUids: ['claimed'] },
          estimate: {
            modelCalls: { min: 2, max: 8 },
            costUsd: { min: 0.012, max: 0.048 },
            assumption: expect.stringContaining('3,000 tokens in and 1,500 out'),
          },
        });
        expect(snapshot()).toBe(before);
        expect(aws.getObjectBuffer).not.toHaveBeenCalled();
        expect(generateObjectMock).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
      }
    );

    it('a dry run of a list counts only that list, and keeps a CV whose file check failed', async () => {
      aws.checkObjectExists.mockRejectedValue(named('Forbidden'));
      const answer = await finish(call({ memberUids: ['missing', 'succeeded', 'unknown'] }));
      expect(answer).toMatchObject({ toRead: { memberUids: ['missing'] }, fileNotChecked: 1 });
    });

    it('a dry run ends in time when the storage does not answer', async () => {
      setUp(Array.from({ length: 90 }, (_, index) => cv(`m${index}`)));
      aws.checkObjectExists.mockImplementation(() => new Promise(() => undefined));
      expect(await finish(call({}))).toMatchObject({ toRead: { total: 90 }, fileNotChecked: 90 });
      expect(seconds()).toBeLessThanOrEqual(50);
    });

    it('a real run reads the same ones, and a missing file does not come back', async () => {
      expect(await run()).toEqual({
        dryRun: false,
        done: 3,
        remaining: 0,
        stoppedBy: null,
        results: [
          { memberUid: 'nothing', oldStatus: 'NOTHING_FOUND', newStatus: 'SUCCEEDED' },
          { memberUid: 'failed', oldStatus: 'FAILED', newStatus: 'SUCCEEDED' },
          { memberUid: 'missing', oldStatus: 'NOTHING_FOUND', newStatus: 'FILE_MISSING' },
        ],
      });
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(stored('failed')).toMatchObject({ status: 'SUCCEEDED', errorCode: null, errorMessage: null });
      expect(stored('failed').payload.experiences).toEqual([expect.objectContaining({ company: 'Made Up Gardens' })]);
      expect(stored('missing').status).toBe('NOTHING_FOUND');
    });

    it('a real run of a list reads only that list', async () => {
      const answer = await run({ memberUids: ['failed', 'succeeded', 'deleted'] });
      expect(answer.results.map((result: any) => result.memberUid)).toEqual(['failed']);
      expect(answer.remaining).toBe(0);
      expect(stored('nothing').reparsedAt).toBeNull();
    });
  });

  describe('the claim', () => {
    it('lets two calls at once never read the same CV', async () => {
      setUp([cv('ada'), cv('ben'), cv('cleo')]);
      const answers = await finish(
        Promise.all([call({ dryRun: false, memberUids: 'all' }), call({ dryRun: false, memberUids: 'all' })])
      );
      const read = answers.flatMap((answer) => answer.results.map((result: any) => result.memberUid));
      expect(read.sort()).toEqual(['ada', 'ben', 'cleo']);
      expect(generateObjectMock).toHaveBeenCalledTimes(3);
    });

    it('is there before the model is asked, and the status stays as it was', async () => {
      setUp([cv('ada')]);
      generateObjectMock.mockImplementation(async () => {
        expect(stored('ada')).toMatchObject({ status: 'NOTHING_FOUND', reparsedAt: START });
        return FOUND;
      });
      expect((await run()).results).toEqual([{ memberUid: 'ada', oldStatus: 'NOTHING_FOUND', newStatus: 'SUCCEEDED' }]);
    });

    it('stays after a read that finds no jobs, so the CV is not read a third time', async () => {
      setUp([cv('ada', { status: 'FAILED', errorCode: 'PARSE_FAILED', errorMessage: 'x' })]);
      generateObjectMock.mockResolvedValue(NO_JOBS);
      expect(await run()).toMatchObject({ done: 1, remaining: 0, results: [{ newStatus: 'NOTHING_FOUND' }] });
      expect(stored('ada')).toMatchObject({ status: 'NOTHING_FOUND', errorCode: null, errorMessage: null });
      expect(await run()).toMatchObject({ done: 0, results: [] });
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
    });

    it('is given back on request for a listed CV, but not one that may be in use', async () => {
      setUp([
        cv('old', { reparsedAt: new Date(START.getTime() - 121_000) }),
        cv('fresh', { reparsedAt: new Date(START.getTime() - 60_000) }),
        cv('done', { status: 'SUCCEEDED', reparsedAt: new Date(START.getTime() - 121_000) }),
        cv('other', { reparsedAt: new Date(START.getTime() - 121_000) }),
      ]);
      const memberUids = ['old', 'fresh', 'done'];
      expect((await run({ memberUids })).results).toEqual([]);
      const answer = await run({ memberUids, retryClaimed: true });
      expect(answer.results.map((result: any) => result.memberUid)).toEqual(['old']);
      expect(stored('done').reparsedAt).not.toBeNull();
      expect(stored('other').reparsedAt).not.toBeNull();
    });

    it('is cleared by a new upload', async () => {
      setUp([cv('ada', { reparsedAt: START })]);
      jest.spyOn(imports, 'runParse').mockResolvedValue(undefined);
      await imports.upload('ada', { buffer: Buffer.from('%PDF'), size: 4 } as never, 'ada@example.com');
      expect(stored('ada')).toMatchObject({ status: 'PROCESSING', reparsedAt: null });
    });
  });

  describe('an error', () => {
    const kept = (extra: object) => ({ status: 'NOTHING_FOUND', errorCode: null, payload: null, ...extra });

    it.each([
      ['the API is overloaded', () => generateObjectMock.mockRejectedValue(unavailable())],
      ['the API rejects the request', () => generateObjectMock.mockRejectedValue(rejectedRequest())],
      ['the storage fails', () => aws.getObjectBuffer.mockRejectedValue(named('Forbidden'))],
      ['the storage hangs', () => aws.getObjectBuffer.mockReturnValue(new Promise(() => undefined))],
      [
        'the API fails after an empty list',
        () => generateObjectMock.mockRejectedValue(unavailable()).mockResolvedValueOnce(NO_JOBS),
      ],
    ])('gives the claim back and keeps the status when %s', async (_name, fail) => {
      setUp([cv('ada')]);
      fail();
      expect(await run()).toMatchObject({
        done: 0,
        remaining: 1,
        results: [{ memberUid: 'ada', oldStatus: 'NOTHING_FOUND', newStatus: 'TRY_AGAIN' }],
      });
      expect(stored('ada')).toMatchObject(kept({ reparsedAt: null }));
      expect(emit).not.toHaveBeenCalled();
    });

    it('gives back only its own claim', async () => {
      setUp([cv('ada')]);
      const later = new Date(START.getTime() + 1000);
      generateObjectMock.mockImplementation(async () => {
        // Freed by `retryClaimed` and taken by another request.
        stored('ada').reparsedAt = later;
        throw rejectedRequest();
      });
      await run();
      expect(stored('ada').reparsedAt).toEqual(later);
    });

    it('gives the claim back when the result cannot be saved', async () => {
      setUp([cv('ada')]);
      const updateMany = db.updateMany.bind(db);
      jest.spyOn(db, 'updateMany').mockImplementation((model, args) => {
        if (args.data.status) throw named('PrismaClientKnownRequestError', { code: 'P2023' });
        return updateMany(model, args);
      });
      expect((await run()).results).toEqual([expect.objectContaining({ newStatus: 'TRY_AGAIN' })]);
      expect(stored('ada')).toMatchObject(kept({ reparsedAt: null }));
    });

    it.each([
      ['answers do not match the schema', () => generateObjectMock.mockRejectedValue(invalidAnswer()), 2],
      ['the file is broken', () => extractPdfTextMock.mockRejectedValue(named('Error')), 0],
      ['the file has no text', () => extractPdfTextMock.mockResolvedValue(''), 0],
    ])('keeps the claim and the status when %s', async (_name, fail, calls) => {
      setUp([cv('ada')]);
      fail();
      expect(await run()).toMatchObject({ done: 1, remaining: 0, results: [{ newStatus: 'NOTHING_FOUND' }] });
      expect(stored('ada')).toMatchObject(kept({ reparsedAt: START }));
      expect(generateObjectMock).toHaveBeenCalledTimes(calls);
      expect(emit).not.toHaveBeenCalled();
    });

    it('stops the batch after two in a row, and the next call starts with the other CVs', async () => {
      setUp(['a', 'b', 'c', 'd'].map((name) => cv(name)));
      generateObjectMock.mockRejectedValue(rejectedRequest());
      const first = await run({ batchSize: 5 });
      expect(first).toMatchObject({ done: 0, remaining: 4, stoppedBy: 'ERRORS' });
      expect(first.results).toHaveLength(2);
      generateObjectMock.mockResolvedValue(FOUND);
      const second = await run({ batchSize: 5 });
      expect(second.results.map((result: any) => result.memberUid)).toEqual(['c', 'd', 'a', 'b']);
    });

    it('does not stop the batch when a good read is between two', async () => {
      setUp(['a', 'b', 'c', 'd'].map((name) => cv(name)));
      generateObjectMock
        .mockRejectedValueOnce(rejectedRequest())
        .mockResolvedValueOnce(FOUND)
        .mockRejectedValueOnce(rejectedRequest());
      expect(await run({ batchSize: 4 })).toMatchObject({ done: 2, remaining: 2, stoppedBy: null });
    });
  });

  describe('a member who acts during the re-read', () => {
    it.each([
      ['finds jobs', () => FOUND],
      [
        'ends in an error',
        () => {
          throw rejectedRequest();
        },
      ],
    ])('keeps a new upload when the re-read %s', async (_name, end) => {
      setUp([cv('ada')]);
      jest.spyOn(imports, 'runParse').mockResolvedValue(undefined);
      generateObjectMock.mockImplementation(async () => {
        await imports.upload('ada', { buffer: Buffer.from('%PDF'), size: 4 } as never, 'ada@example.com');
        return end();
      });
      expect((await run()).results).toEqual([expect.objectContaining({ newStatus: 'CHANGED_BY_MEMBER' })]);
      expect(stored('ada')).toMatchObject({ status: 'PROCESSING', reparsedAt: null });
      expect(stored('ada').uid).not.toBe('cv-ada');
      expect(emit).not.toHaveBeenCalled();
    });

    it('keeps a removal', async () => {
      setUp([cv('ada')]);
      generateObjectMock.mockImplementation(async () => {
        await imports.remove('ada', 'ada@example.com');
        emit.mockClear();
        return FOUND;
      });
      expect(await run()).toMatchObject({ remaining: 0, results: [{ newStatus: 'CHANGED_BY_MEMBER' }] });
      expect(stored('ada')).toBeUndefined();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('the clock of the request', () => {
    const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => cv(name));

    it('reads batchSize CVs, one after another, 2 seconds apart', async () => {
      setUp(many);
      const starts: number[] = [];
      generateObjectMock.mockImplementation((args) => {
        starts.push(seconds());
        return takes(1000, FOUND)(args);
      });
      expect(await run()).toMatchObject({ done: 3, remaining: 3, stoppedBy: null });
      expect(starts).toEqual([0, 3, 6]);
    });

    it('starts no CV after 20 seconds, and says what is left', async () => {
      setUp(many);
      generateObjectMock.mockImplementation(takes(9_000, FOUND));
      // They start at 0 and 11; the third one would start at 22.
      expect(await run({ batchSize: 5 })).toMatchObject({ done: 2, remaining: 4, stoppedBy: 'TIME' });
      expect(stored('c').reparsedAt).toBeNull();
    });

    it('ends by 50 seconds when the calls of a CV that started at 19 hang', async () => {
      setUp([cv('a'), cv('b')]);
      // The second CV starts at 19 and its first call is stopped after 30 seconds, at 49: too late for a retry.
      generateObjectMock.mockImplementationOnce(takes(17_000, FOUND)).mockImplementation(hang);
      const answer = await run();
      expect(answer.results).toEqual([
        { memberUid: 'a', oldStatus: 'NOTHING_FOUND', newStatus: 'SUCCEEDED' },
        { memberUid: 'b', oldStatus: 'NOTHING_FOUND', newStatus: 'TRY_AGAIN' },
      ]);
      expect(stored('b')).toMatchObject({ status: 'NOTHING_FOUND', reparsedAt: null });
      expect(seconds()).toBeGreaterThan(45);
      expect(seconds()).toBeLessThanOrEqual(50);
    });

    it('stops a call that is still open at 50 seconds', async () => {
      setUp([cv('a'), cv('b')]);
      // The second CV starts at 19: an API error at 34, and the retry at 36 hangs. Alone it could run to 66.
      generateObjectMock
        .mockImplementationOnce(takes(17_000, FOUND))
        .mockImplementationOnce(takes(15_000, unavailable()))
        .mockImplementation(hang);
      expect((await run()).results[1]).toMatchObject({ newStatus: 'TRY_AGAIN' });
      expect(generateObjectMock).toHaveBeenCalledTimes(3);
      expect(seconds()).toBe(50);
      expect(stored('b')).toMatchObject({ status: 'NOTHING_FOUND', reparsedAt: null });
    });

    it('starts no model call after 40 seconds', async () => {
      setUp([cv('a'), cv('b')]);
      generateObjectMock.mockImplementationOnce(takes(17_000, FOUND)).mockImplementation(takes(20_000, unavailable()));
      // The error comes at 39 seconds and the retry would start at 41.
      expect((await run()).results[1]).toMatchObject({ newStatus: 'TRY_AGAIN' });
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(seconds()).toBe(39);
    });

    it.each([
      ['empty', NO_JOBS],
      ['invalid', invalidAnswer()],
    ])('does not take an %s first read for the result when it is too late for the second one', async (_name, first) => {
      setUp([cv('a'), cv('b')]);
      // The second CV starts at 19 and its first read ends at 41. The jobs are there for a second read.
      generateObjectMock
        .mockImplementationOnce(takes(17_000, FOUND))
        .mockImplementationOnce(takes(22_000, first))
        .mockImplementation(takes(1000, FOUND));
      const answer = await run();
      expect(answer).toMatchObject({ done: 1, remaining: 1 });
      expect(answer.results[1]).toEqual({ memberUid: 'b', oldStatus: 'NOTHING_FOUND', newStatus: 'TRY_AGAIN' });
      expect(stored('b')).toMatchObject({ status: 'NOTHING_FOUND', reparsedAt: null });
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect((await run()).results).toEqual([expect.objectContaining({ memberUid: 'b', newStatus: 'SUCCEEDED' })]);
    });

    it('takes a late empty read for the result when a second one is not needed', async () => {
      setUp([cv('a'), cv('b')]);
      extractPdfTextMock.mockResolvedValue('Page 1');
      generateObjectMock.mockImplementationOnce(takes(17_000, FOUND)).mockImplementationOnce(takes(22_000, NO_JOBS));
      expect((await run()).results[1]).toMatchObject({ newStatus: 'NOTHING_FOUND' });
      expect(stored('b').reparsedAt).not.toBeNull();
    });

    it('asks no model when the file takes too long to read', async () => {
      setUp([cv('a')]);
      extractPdfTextMock.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 41_000));
        return CV_TEXT;
      });
      expect((await run()).results).toEqual([expect.objectContaining({ newStatus: 'TRY_AGAIN' })]);
      expect(generateObjectMock).not.toHaveBeenCalled();
      expect(stored('a').reparsedAt).toBeNull();
    });
  });

  it('tells the AI summary once per finished re-read', async () => {
    setUp([cv('a'), cv('b')]);
    generateObjectMock.mockResolvedValue(NO_JOBS).mockResolvedValueOnce(FOUND);
    await run();
    expect(emit.mock.calls).toEqual([
      [CANDIDATE_SUMMARY_SOURCE_CHANGED, { memberUid: 'a', immediate: true }],
      [CANDIDATE_SUMMARY_SOURCE_CHANGED, { memberUid: 'b', immediate: true }],
    ]);
  });

  it('puts no name, file name or text in the answer or the logs', async () => {
    setUp([cv('a'), cv('b'), cv('c'), cv('d'), cv('e')]);
    generateObjectMock
      .mockResolvedValueOnce(FOUND)
      .mockRejectedValueOnce(rejectedRequest())
      .mockRejectedValueOnce(invalidAnswer())
      .mockRejectedValueOnce(invalidAnswer());
    extractPdfTextMock.mockResolvedValueOnce(CV_TEXT).mockResolvedValueOnce(CV_TEXT).mockResolvedValueOnce(CV_TEXT);
    extractPdfTextMock.mockRejectedValueOnce(named('Error'));
    aws.getObjectBuffer.mockImplementation(async (_bucket, key) => {
      if (key === 'cvs/e.pdf') throw named(`Error for ${key}`);
      return Buffer.from('%PDF');
    });
    const answer = await run({ batchSize: 5 });
    expect(answer.results).toHaveLength(5);
    const written = JSON.stringify([answer, ...logs.flatMap((log) => log.mock.calls)]);
    expect(written).toContain('cv reparse: ');
    for (const secret of ['Name of', 'secret', '.pdf', 'Ada Example', 'Gardener', 'Made Up', 'example.com']) {
      expect(written).not.toContain(secret);
    }
  });
});
