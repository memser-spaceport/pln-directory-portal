jest.mock('ai', () => ({ generateObject: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ openai: { responses: jest.fn() } }));
jest.mock('@ai-sdk/google', () => ({ google: jest.fn() }));
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: jest.fn(), createAnthropic: jest.fn() }));
jest.mock('./member-cv-pdf.util', () => ({ extractPdfText: jest.fn(), assertPdfFile: jest.fn() }));
jest.mock('./member-cv-imports.constants', () => ({
  ...jest.requireActual('./member-cv-imports.constants'),
  CV_PARSE_RETRY_DELAY_MS: 7,
}));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class CacheService {} }));
jest.mock('../utils/location-transfer/location-transfer.service', () => ({
  LocationTransferService: class LocationTransferService {},
}));
jest.mock('../utils/aws/aws.service', () => ({ AwsService: class AwsService {} }));
jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));
jest.mock('../shared/prisma.service', () => ({ PrismaService: class PrismaService {} }));
jest.mock('../shared/ai-provider.service', () => ({ AiProviderService: class AiProviderService {} }));

import { Logger } from '@nestjs/common';
import { generateObject } from 'ai';
import zodToJsonSchema from 'zod-to-json-schema';
import { CV_PARSE_RETRY_DELAY_MS } from './member-cv-imports.constants';
import { MemberCvImportsService, normalizeParsedProfile } from './member-cv-imports.service';
import { extractPdfText } from './member-cv-pdf.util';
import { CvParseLlmProfileSchema } from './member-cv-parse.schema';

const doGenerate = jest.fn();
const generateObjectMock = generateObject as unknown as jest.Mock;
const extractPdfTextMock = extractPdfText as jest.Mock;

// Made-up people and companies only.
const CV_TEXT =
  'Ada Example\nExperience\nGardener, Made Up Gardens\nOct 2021 - Present\nLooks after the invented roses.';
const JOB = {
  title: 'Gardener',
  company: 'Made Up Gardens',
  description: 'Looks after the invented roses.',
  startDate: '2021-10',
  endDate: null,
  isCurrent: true,
  location: null,
};
const EMPTY = { role: null, location: null, skills: [] as string[], experiences: [] as unknown[] };
/** What `generateObject` does: it asks the model, then gives the object or throws an error without the finish reason. */
const answer = (object: unknown, finishReason = 'stop') => ({ object, finishReason });
const endsWith =
  (finishReason: string, error: Error) =>
  async ({ model }: any) => {
    doGenerate.mockResolvedValueOnce({ finishReason });
    await model.doGenerate({});
    throw error;
  };
const named = (name: string, extra: object = {}) => Object.assign(new Error(`${name}: ${CV_TEXT}`), { name, ...extra });

describe('the CV parse (LAB-3782)', () => {
  const updateMany = jest.fn();
  let info: jest.SpyInstance;
  let error: jest.SpyInstance;
  let service: MemberCvImportsService;

  beforeEach(() => {
    jest.resetAllMocks();
    updateMany.mockResolvedValue({ count: 1 });
    extractPdfTextMock.mockResolvedValue(CV_TEXT);
    doGenerate.mockResolvedValue({ finishReason: 'stop' });
    info = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    service = new MemberCvImportsService(
      { memberCvImport: { updateMany } } as never,
      {} as never,
      { getResponsesModel: () => ({ doGenerate }), getModelName: () => 'gemini-test' } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: jest.fn() } as never
    );
  });

  afterEach(() => jest.restoreAllMocks());

  const parse = () => service.runParse('member-1', 'import-1', Buffer.from('%PDF'));
  const saved = () => updateMany.mock.calls.map(([args]) => args.data);
  const lines = () =>
    info.mock.calls.map(([level, text]) => {
      expect(level).toBe('info');
      expect(text).toMatch(/^cv parse: /);
      return JSON.parse(String(text).slice('cv parse: '.length));
    });
  const prompts = () => generateObjectMock.mock.calls.map(([args]) => `${args.system}\n${args.prompt}`);

  describe('what the model must return', () => {
    it('requires every field, also in each job', () => {
      const schema = zodToJsonSchema(CvParseLlmProfileSchema, { $refStrategy: 'none' }) as any;
      expect([...schema.required].sort()).toEqual(['experiences', 'location', 'role', 'skills']);
      const job = schema.properties.experiences.items;
      expect([...job.required].sort()).toEqual(Object.keys(job.properties).sort());
      expect(JSON.stringify(schema)).not.toContain('"default"');
    });

    it('does not take a missing list of jobs for an empty one', () => {
      const { experiences, ...withoutList } = EMPTY;
      expect(experiences).toEqual([]);
      expect(CvParseLlmProfileSchema.safeParse(withoutList).success).toBe(false);
      expect(CvParseLlmProfileSchema.safeParse({}).success).toBe(false);
      expect(CvParseLlmProfileSchema.safeParse(EMPTY).success).toBe(true);
    });

    it('takes null for each text the CV does not have, and stores the same shape as before', () => {
      const parsed = CvParseLlmProfileSchema.parse({
        ...EMPTY,
        experiences: [{ ...JOB, description: null, startDate: null }],
      });
      expect(normalizeParsedProfile(parsed)).toEqual({
        role: '',
        location: '',
        skills: [],
        experiences: [
          {
            key: 'parsed-1',
            title: 'Gardener',
            company: 'Made Up Gardens',
            description: '',
            startDate: '',
            endDate: null,
            isCurrent: true,
            location: '',
          },
        ],
      });
      expect(CvParseLlmProfileSchema.safeParse({ ...EMPTY, experiences: [{ ...JOB, title: null }] }).success).toBe(
        true
      );
      expect(CvParseLlmProfileSchema.safeParse({ ...EMPTY, experiences: [{ ...JOB, company: null }] }).success).toBe(
        true
      );
    });
  });

  describe('the second read', () => {
    it('is not made when the first one finds a job', async () => {
      generateObjectMock.mockResolvedValue(answer({ ...EMPTY, experiences: [JOB] }));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(1);
      expect(saved()).toEqual([expect.objectContaining({ status: 'SUCCEEDED' })]);
    });

    it('is made when readable text gives no jobs, and its jobs are saved', async () => {
      generateObjectMock
        .mockResolvedValueOnce(answer(EMPTY))
        .mockResolvedValueOnce(answer({ ...EMPTY, experiences: [JOB] }));
      await parse();
      expect(saved()).toEqual([
        expect.objectContaining({
          status: 'SUCCEEDED',
          payload: expect.objectContaining({ experiences: [expect.objectContaining({ company: 'Made Up Gardens' })] }),
        }),
      ]);
      const [first, second] = prompts();
      expect(second).toContain(CV_TEXT);
      expect(second).not.toBe(first);
    });

    it('is made when the first one gives skills but no jobs', async () => {
      generateObjectMock.mockResolvedValue(answer({ ...EMPTY, skills: ['Pruning'] }));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
    });

    it('is made when every job was dropped as incomplete', async () => {
      generateObjectMock.mockResolvedValue(answer({ ...EMPTY, experiences: [{ ...JOB, company: null }] }));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(saved()).toEqual([expect.objectContaining({ status: 'NOTHING_FOUND' })]);
    });

    it('is the last one: NOTHING_FOUND after two empty lists', async () => {
      generateObjectMock.mockResolvedValue(answer(EMPTY));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(saved()).toEqual([expect.objectContaining({ status: 'NOTHING_FOUND' })]);
    });

    it('is not made for a PDF with almost no letters', async () => {
      extractPdfTextMock.mockResolvedValue('Page 1 / 2   0123456789 0123456789 0123456789 0123456789\nAda Example');
      generateObjectMock.mockResolvedValue(answer(EMPTY));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(1);
      expect(saved()).toEqual([expect.objectContaining({ status: 'NOTHING_FOUND' })]);
    });

    it('is made for a short CV of one job line', async () => {
      extractPdfTextMock.mockResolvedValue(
        'Ada Example\nGardener\nExperience\nGardener, Made Up Gardens\n2023-05 - present'
      );
      generateObjectMock.mockResolvedValue(answer(EMPTY));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
    });

    it('is made after an answer without the list of jobs, and two of them are FAILED, not NOTHING_FOUND', async () => {
      generateObjectMock.mockRejectedValue(named('AI_NoObjectGeneratedError'));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(saved()).toEqual([expect.objectContaining({ status: 'FAILED', errorCode: 'PARSE_FAILED' })]);
    });

    it('is made after an error that may pass, with the same prompt', async () => {
      generateObjectMock
        .mockRejectedValueOnce(named('AI_APICallError', { isRetryable: true, statusCode: 503 }))
        .mockResolvedValueOnce(answer({ ...EMPTY, experiences: [JOB] }));
      await parse();
      expect(saved()).toEqual([expect.objectContaining({ status: 'SUCCEEDED' })]);
      const [first, second] = prompts();
      expect(second).toBe(first);
    });

    it('decides: an empty list and then an API error is FAILED, with no third call', async () => {
      generateObjectMock
        .mockResolvedValueOnce(answer(EMPTY))
        .mockRejectedValue(named('AI_APICallError', { isRetryable: true, statusCode: 503 }));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(saved()).toEqual([expect.objectContaining({ status: 'FAILED', errorCode: 'PARSE_FAILED' })]);
    });

    it.each([
      ['an invalid answer', () => named('AI_NoObjectGeneratedError')],
      ['an API error', () => named('AI_APICallError', { isRetryable: true, statusCode: 503 })],
    ])('is the last one after %s: an empty list is NOTHING_FOUND, with no third call', async (_name, failure) => {
      generateObjectMock.mockRejectedValueOnce(failure()).mockResolvedValue(answer(EMPTY));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(saved()).toEqual([expect.objectContaining({ status: 'NOTHING_FOUND' })]);
    });

    describe('the wait before it', () => {
      const waits = (timer: jest.SpyInstance) => timer.mock.calls.filter(([, ms]) => ms === CV_PARSE_RETRY_DELAY_MS);

      it('is 2 seconds', () => {
        expect(jest.requireActual('./member-cv-imports.constants').CV_PARSE_RETRY_DELAY_MS).toBe(2000);
      });

      it('comes after an API error, and the second call waits for it', async () => {
        generateObjectMock
          .mockRejectedValueOnce(named('AI_APICallError', { isRetryable: true, statusCode: 503 }))
          .mockResolvedValueOnce(answer({ ...EMPTY, experiences: [JOB] }));
        const timer = jest.spyOn(global, 'setTimeout').mockImplementation((() => 0) as never);
        const parsing = parse();
        await new Promise((resolve) => setImmediate(resolve));
        expect(waits(timer)).toHaveLength(1);
        expect(generateObjectMock).toHaveBeenCalledTimes(1);
        (waits(timer)[0][0] as () => void)();
        await parsing;
        expect(generateObjectMock).toHaveBeenCalledTimes(2);
      });

      it.each([
        ['an empty list', () => generateObjectMock.mockResolvedValue(answer(EMPTY)), 2],
        ['an invalid answer', () => generateObjectMock.mockRejectedValue(named('AI_NoObjectGeneratedError')), 2],
        [
          'an API error that will not pass',
          () => generateObjectMock.mockRejectedValue(named('AI_APICallError', { isRetryable: false })),
          1,
        ],
      ])('does not come after %s', async (_name, arrange, calls) => {
        arrange();
        const timer = jest.spyOn(global, 'setTimeout');
        await parse();
        expect(generateObjectMock).toHaveBeenCalledTimes(calls);
        expect(waits(timer)).toHaveLength(0);
      });

      it('does not come after the last read', async () => {
        generateObjectMock.mockRejectedValue(named('AI_APICallError', { isRetryable: true }));
        const timer = jest.spyOn(global, 'setTimeout');
        await parse();
        expect(waits(timer)).toHaveLength(1);
      });
    });

    it('is not made after an error that will not pass', async () => {
      generateObjectMock.mockRejectedValue(named('AI_APICallError', { isRetryable: false, statusCode: 400 }));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(1);
      expect(saved()).toEqual([expect.objectContaining({ status: 'FAILED', errorCode: 'PARSE_FAILED' })]);
    });

    it('is the only retry: the SDK makes none of its own', async () => {
      generateObjectMock.mockResolvedValue(answer(EMPTY));
      await parse();
      expect(generateObjectMock.mock.calls.map(([args]) => args.maxRetries)).toEqual([0, 0]);
    });
  });

  describe('the log', () => {
    const base = { memberUid: 'member-1', importUid: 'import-1', textLength: CV_TEXT.length, model: 'gemini-test' };

    it('has one line per read with the counts', async () => {
      const incomplete = { ...JOB, title: ' ' };
      generateObjectMock
        .mockResolvedValueOnce(answer({ ...EMPTY, skills: ['Pruning'], experiences: [incomplete] }))
        .mockResolvedValueOnce(answer({ ...EMPTY, skills: ['Pruning', 'Digging'], experiences: [JOB, incomplete] }));
      await parse();
      const ms = expect.any(Number);
      expect(lines()).toEqual([
        { ...base, attempt: 1, outcome: 'NO_JOBS', jobsFound: 1, jobsKept: 0, skills: 1, finishReason: 'stop', ms },
        { ...base, attempt: 2, outcome: 'JOBS_FOUND', jobsFound: 2, jobsKept: 1, skills: 2, finishReason: 'stop', ms },
      ]);
    });

    it('has a line for an invalid answer, an API error and a PDF that cannot be read', async () => {
      generateObjectMock
        .mockRejectedValueOnce(named('AI_NoObjectGeneratedError'))
        .mockRejectedValueOnce(named('AI_APICallError', { isRetryable: true, statusCode: 503 }));
      await parse();
      extractPdfTextMock.mockResolvedValueOnce('');
      await parse();
      extractPdfTextMock.mockRejectedValueOnce(named('PdfError'));
      await parse();
      expect(lines()).toMatchObject([
        { attempt: 1, outcome: 'INVALID_ANSWER', error: 'AI_NoObjectGeneratedError', jobsFound: null, jobsKept: null },
        { attempt: 2, outcome: 'MODEL_ERROR', error: 'AI_APICallError', httpStatus: 503 },
        { attempt: 0, outcome: 'UNREADABLE_PDF', textLength: 0 },
        { attempt: 0, outcome: 'PDF_ERROR', textLength: null, error: 'PdfError' },
      ]);
    });

    describe('explains a failed read', () => {
      const invalid = (extra: object = {}) => named('AI_NoObjectGeneratedError', extra);
      const apiError = (extra: object) => named('AI_APICallError', { isRetryable: false, ...extra });
      const LEAK = `Bad request: ${CV_TEXT}`;

      it.each([
        [
          'an answer without the list of jobs',
          endsWith('stop', invalid({ text: '{"role":"Gardener"}' })),
          { outcome: 'INVALID_ANSWER', finishReason: 'stop', answerLength: 19 },
        ],
        [
          'an answer that was cut off',
          endsWith('length', invalid({ text: '{"role":"Gard' })),
          { outcome: 'INVALID_ANSWER', finishReason: 'length', answerLength: 13 },
        ],
        [
          'a safety block, with no answer',
          endsWith('content-filter', invalid()),
          { outcome: 'INVALID_ANSWER', finishReason: 'content-filter' },
        ],
        [
          'a rejected request',
          async () => {
            throw apiError({
              statusCode: 400,
              data: { error: { code: 400, message: LEAK, status: 'INVALID_ARGUMENT' } },
              responseBody: LEAK,
              requestBodyValues: { contents: LEAK },
            });
          },
          { outcome: 'MODEL_ERROR', finishReason: null, httpStatus: 400, providerStatus: 'INVALID_ARGUMENT' },
        ],
        [
          'a lost connection',
          async () => {
            throw apiError({ cause: Object.assign(new Error(LEAK), { code: 'ECONNRESET' }) });
          },
          { outcome: 'MODEL_ERROR', finishReason: null, code: 'ECONNRESET' },
        ],
        [
          'text in the place of a code',
          async () => {
            throw apiError({ data: { error: { status: LEAK } }, code: LEAK, cause: { code: CV_TEXT } });
          },
          { outcome: 'MODEL_ERROR', finishReason: null },
        ],
      ])('%s', async (_name, ask, expected) => {
        generateObjectMock.mockImplementation(ask);
        await parse();
        const name = expected.outcome === 'INVALID_ANSWER' ? 'AI_NoObjectGeneratedError' : 'AI_APICallError';
        expect(lines()[0]).toEqual({
          ...base,
          attempt: 1,
          jobsFound: null,
          jobsKept: null,
          skills: null,
          ms: expect.any(Number),
          error: name,
          ...expected,
        });
        const logged = JSON.stringify([...info.mock.calls, ...error.mock.calls]);
        expect(logged).not.toMatch(/Ada|Gard|Made Up|roses|Oct 2021|Bad request/);
      });

      it('does not give the second read the finish reason of the first', async () => {
        generateObjectMock.mockImplementationOnce(endsWith('length', invalid())).mockRejectedValueOnce(apiError({}));
        await parse();
        expect(lines().map(({ finishReason }) => finishReason)).toEqual(['length', null]);
      });

      it('also in the error line, when the save fails', async () => {
        generateObjectMock.mockResolvedValue(answer({ ...EMPTY, experiences: [JOB] }));
        updateMany.mockRejectedValueOnce(named('PrismaClientKnownRequestError', { code: 'P2002' }));
        await parse();
        expect(error).toHaveBeenCalledWith(
          'CV parse error for import-1: {"error":"PrismaClientKnownRequestError","code":"P2002"}'
        );
      });
    });

    it('never holds text of the CV, also when the save fails', async () => {
      generateObjectMock.mockRejectedValueOnce(named('AI_NoObjectGeneratedError'));
      generateObjectMock.mockResolvedValueOnce(answer({ ...EMPTY, role: 'Gardener', experiences: [JOB] }));
      updateMany.mockRejectedValueOnce(named('PrismaClientValidationError'));
      await parse();
      expect(saved().map((data) => data.status)).toEqual(['SUCCEEDED', 'FAILED']);
      expect(error).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify([...info.mock.calls, ...error.mock.calls]);
      expect(logged).not.toMatch(/Ada|Gardener|Made Up|roses|Oct 2021/);
      expect(logged).toContain('PrismaClientValidationError');
    });
  });

  it('drops a job with no title or no company, as the import into the profile does', () => {
    const jobs = [JOB, { ...JOB, title: null }, { ...JOB, company: null }, { ...JOB, company: '  ' }];
    expect(normalizeParsedProfile({ ...EMPTY, experiences: jobs }).experiences).toHaveLength(1);
  });
});
