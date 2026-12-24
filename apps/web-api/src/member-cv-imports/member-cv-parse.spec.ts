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

import { Logger } from '@nestjs/common';
import { generateObject } from 'ai';
import zodToJsonSchema from 'zod-to-json-schema';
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
const unavailable = () => named('AI_APICallError', { isRetryable: true, statusCode: 503 });

describe('the CV parse (LAB-3782)', () => {
  const updateMany = jest.fn();
  let info: jest.SpyInstance;
  let error: jest.SpyInstance;
  let service: MemberCvImportsService;
  /** Milliseconds from the start of the parse to each model call. */
  let callTimes: number[];
  let parseStart: number;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers('modern');
    callTimes = [];
    updateMany.mockResolvedValue({ count: 1 });
    extractPdfTextMock.mockResolvedValue(CV_TEXT);
    doGenerate.mockResolvedValue({ finishReason: 'stop' });
    info = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    service = new MemberCvImportsService(
      { memberCvImport: { updateMany } } as never,
      {} as never,
      {
        getResponsesModel: () => {
          callTimes.push(Date.now() - parseStart);
          return { doGenerate };
        },
        getModelName: () => 'gemini-test',
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: jest.fn() } as never
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** Runs the parse to its end, one second of fake time after another. */
  const parse = async () => {
    let ended = false;
    parseStart = Date.now();
    const parsing = service.runParse('member-1', 'import-1', Buffer.from('%PDF')).finally(() => (ended = true));
    for (let second = 0; second < 300; second++) {
      for (let i = 0; i < 50; i++) await Promise.resolve();
      if (ended) return parsing;
      jest.advanceTimersByTime(1000);
    }
    throw new Error('The parse did not end in 300 seconds');
  };
  /** An answer or an error that takes this long. Like `fetch`, it ends at once when its signal is aborted. */
  const after =
    (ms: number, result: unknown) =>
    async ({ abortSignal }: { abortSignal?: AbortSignal } = {}) => {
      await new Promise<void>((resolve, reject) => {
        const stop = () => reject(named('AbortError', { code: 20 }));
        if (abortSignal?.aborted) return stop();
        abortSignal?.addEventListener('abort', stop);
        if (Number.isFinite(ms)) setTimeout(resolve, ms);
      });
      if (result instanceof Error) throw result;
      return result;
    };
  const hang = after(Infinity, null);
  const statuses = () => saved().map(({ status }) => status);
  const kinds = () => lines().map(({ attempt, kind, outcome }) => `${attempt} ${kind} ${outcome}`);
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

    it('is the last one after an invalid answer: an empty list is NOTHING_FOUND, with no third call', async () => {
      generateObjectMock.mockRejectedValueOnce(named('AI_NoObjectGeneratedError')).mockResolvedValue(answer(EMPTY));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(statuses()).toEqual(['NOTHING_FOUND']);
    });

    it('decides: an empty list and then an invalid answer is FAILED, with no third call', async () => {
      generateObjectMock.mockResolvedValueOnce(answer(EMPTY)).mockRejectedValue(named('AI_NoObjectGeneratedError'));
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(2);
      expect(statuses()).toEqual(['FAILED']);
    });

    it('comes with no wait', async () => {
      generateObjectMock.mockResolvedValue(answer(EMPTY));
      await parse();
      expect(callTimes).toEqual([0, 0]);
    });

    it('is asked without the retries of the SDK', async () => {
      generateObjectMock.mockResolvedValue(answer(EMPTY));
      await parse();
      expect(generateObjectMock.mock.calls.map(([args]) => args.maxRetries)).toEqual([0, 0]);
    });
  });

  describe('the tries after an API error', () => {
    const FOUND = answer({ ...EMPTY, experiences: [JOB] });
    const apiError = (extra: object) => named('AI_APICallError', extra);

    it('find the job on the third call, 2 and then 5 seconds later, with the same prompt', async () => {
      generateObjectMock
        .mockRejectedValueOnce(unavailable())
        .mockRejectedValueOnce(unavailable())
        .mockResolvedValue(FOUND);
      await parse();
      expect(statuses()).toEqual(['SUCCEEDED']);
      expect(callTimes).toEqual([0, 2000, 7000]);
      expect(new Set(prompts()).size).toBe(1);
      expect(kinds()).toEqual(['1 first-read MODEL_ERROR', '2 api-retry MODEL_ERROR', '3 api-retry JOBS_FOUND']);
    });

    it('end after three: FAILED, with no wait after the last one', async () => {
      generateObjectMock.mockRejectedValue(unavailable());
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(3);
      expect(saved()).toEqual([expect.objectContaining({ status: 'FAILED', errorCode: 'PARSE_FAILED' })]);
      expect(Date.now() - parseStart).toBe(7000);
    });

    it('do not use up the second read', async () => {
      generateObjectMock.mockRejectedValueOnce(unavailable()).mockResolvedValue(answer(EMPTY));
      await parse();
      expect(statuses()).toEqual(['NOTHING_FOUND']);
      expect(kinds()).toEqual(['1 first-read MODEL_ERROR', '2 api-retry NO_JOBS', '3 second-read NO_JOBS']);
    });

    it('leave room for the second read after two of them', async () => {
      generateObjectMock
        .mockRejectedValueOnce(unavailable())
        .mockRejectedValueOnce(unavailable())
        .mockRejectedValueOnce(named('AI_NoObjectGeneratedError'))
        .mockResolvedValue(FOUND);
      await parse();
      expect(statuses()).toEqual(['SUCCEEDED']);
      expect(generateObjectMock).toHaveBeenCalledTimes(4);
      expect(kinds()[3]).toBe('4 second-read JOBS_FOUND');
    });

    it('start again at 2 seconds for the second read, and keep its prompt', async () => {
      generateObjectMock
        .mockRejectedValueOnce(unavailable())
        .mockResolvedValueOnce(answer(EMPTY))
        .mockRejectedValueOnce(unavailable())
        .mockResolvedValue(FOUND);
      await parse();
      expect(statuses()).toEqual(['SUCCEEDED']);
      expect(callTimes).toEqual([0, 2000, 2000, 4000]);
      const [first, second, third, fourth] = prompts();
      expect(second).toBe(first);
      expect(third).not.toBe(first);
      expect(fourth).toBe(third);
      expect(kinds()[3]).toBe('4 api-retry JOBS_FOUND');
    });

    it.each([
      ['two errors, an empty list, an error', () => [unavailable(), unavailable(), answer(EMPTY), unavailable()]],
      ['an error, an empty list, two errors', () => [unavailable(), answer(EMPTY), unavailable(), unavailable()]],
      ['an empty list, three errors', () => [answer(EMPTY), unavailable(), unavailable(), unavailable()]],
    ])('stop at 4 calls over all paths: %s', async (_name, results) => {
      results().forEach((result) => generateObjectMock.mockImplementationOnce(after(0, result)));
      generateObjectMock.mockResolvedValue(FOUND);
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(4);
      expect(statuses()).toEqual(['FAILED']);
    });

    const lost = (code: string) => Object.assign(new TypeError('terminated'), { cause: { code } });
    it.each([
      ['408', () => apiError({ isRetryable: true, statusCode: 408 })],
      ['429', () => apiError({ isRetryable: true, statusCode: 429 })],
      ['500', () => apiError({ isRetryable: true, statusCode: 500 })],
      ['502', () => apiError({ isRetryable: true, statusCode: 502 })],
      ['504', () => apiError({ isRetryable: true, statusCode: 504 })],
      ['524, a timeout of a proxy', () => apiError({ isRetryable: true, statusCode: 524 })],
      ['529, an overloaded Anthropic', () => apiError({ isRetryable: true, statusCode: 529 })],
      ['no connection', () => apiError({ isRetryable: true, cause: { code: 'ETIMEDOUT' } })],
      // The SDK marks these as final: the status was 200, and the answer broke off (seen with a real socket).
      ['a reset inside the answer', () => apiError({ isRetryable: false, statusCode: 200, cause: lost('ECONNRESET') })],
      [
        'a closed connection inside the answer',
        () => apiError({ isRetryable: false, statusCode: 200, cause: lost('UND_ERR_SOCKET') }),
      ],
      [
        'a timeout inside the answer',
        () => apiError({ isRetryable: false, statusCode: 200, cause: lost('ETIMEDOUT') }),
      ],
      [
        'a broken pipe inside the answer',
        () => apiError({ isRetryable: false, statusCode: 200, cause: lost('EPIPE') }),
      ],
    ])('are made after %s', async (_name, failure) => {
      generateObjectMock.mockRejectedValueOnce(failure()).mockResolvedValue(FOUND);
      await parse();
      expect(statuses()).toEqual(['SUCCEEDED']);
      expect(callTimes).toEqual([0, 2000]);
    });

    it.each([
      ['400', () => apiError({ isRetryable: false, statusCode: 400 })],
      ['a 400 that broke off', () => apiError({ isRetryable: false, statusCode: 400, cause: lost('ECONNRESET') })],
      ['401', () => apiError({ isRetryable: false, statusCode: 401 })],
      ['403', () => apiError({ isRetryable: false, statusCode: 403 })],
      ['409', () => apiError({ isRetryable: true, statusCode: 409 })],
      ['501', () => apiError({ isRetryable: true, statusCode: 501 })],
      ['503 that the SDK marks as final', () => apiError({ isRetryable: false, statusCode: 503 })],
      [
        'a blocked prompt',
        () => apiError({ isRetryable: false, statusCode: 200, cause: named('AI_TypeValidationError') }),
      ],
      ['an error of our own', () => new Error('bug')],
    ])('are not made after %s', async (_name, failure) => {
      generateObjectMock.mockRejectedValue(failure());
      await parse();
      expect(generateObjectMock).toHaveBeenCalledTimes(1);
      expect(statuses()).toEqual(['FAILED']);
      expect(Date.now() - parseStart).toBe(0);
    });
  });

  describe('the time limit: no call starts later than 40 seconds after the parse', () => {
    const FOUND = answer({ ...EMPTY, experiences: [JOB] });

    it.each([
      ['starts a retry at 40 seconds, the wait included', 38_000, () => unavailable(), [40_000], 'SUCCEEDED'],
      ['starts no retry at 41 seconds, and does not wait', 39_000, () => unavailable(), [], 'FAILED'],
      ['starts a second read at 40 seconds', 40_000, () => answer(EMPTY), [40_000], 'SUCCEEDED'],
      ['starts no second read at 41 seconds', 41_000, () => answer(EMPTY), [], 'NOTHING_FOUND'],
      [
        'starts no second read at 41 seconds after an invalid answer',
        41_000,
        () => named('AI_NoObjectGeneratedError'),
        [],
        'FAILED',
      ],
    ])('%s', async (_name, firstEnds, first, nextCalls, status) => {
      // The time to read the PDF counts too.
      extractPdfTextMock.mockImplementation(() => after(15_000, CV_TEXT)());
      generateObjectMock.mockImplementationOnce(after(firstEnds - 15_000, first())).mockResolvedValue(FOUND);
      await parse();
      expect(callTimes).toEqual([15_000, ...nextCalls]);
      expect(statuses()).toEqual([status]);
      // When no other call is made, the member gets the result at once.
      expect(Date.now() - parseStart).toBe(nextCalls[0] ?? firstEnds);
    });

    it('counts the wait of 5 seconds too', async () => {
      extractPdfTextMock.mockImplementation(() => after(10_000, CV_TEXT)());
      generateObjectMock
        .mockRejectedValueOnce(unavailable())
        .mockImplementationOnce(after(24_000, unavailable()))
        .mockResolvedValue(FOUND);
      await parse();
      expect(callTimes).toEqual([10_000, 12_000]);
      expect(statuses()).toEqual(['FAILED']);
    });
  });

  describe('a call that hangs', () => {
    const FOUND = answer({ ...EMPTY, experiences: [JOB] });

    it('is stopped after 30 seconds, and the next try finds the job', async () => {
      generateObjectMock.mockImplementationOnce(hang).mockResolvedValue(FOUND);
      await parse();
      expect(callTimes).toEqual([0, 32_000]);
      expect(statuses()).toEqual(['SUCCEEDED']);
      expect(kinds()).toEqual(['1 first-read MODEL_ERROR', '2 api-retry JOBS_FOUND']);
      const [first, second] = prompts();
      expect(second).toBe(first);
    });

    it('twice ends as FAILED, with no call after 40 seconds and no row left in PROCESSING', async () => {
      generateObjectMock.mockImplementation(hang);
      await parse();
      expect(callTimes).toEqual([0, 32_000]);
      expect(Date.now() - parseStart).toBe(62_000);
      expect(updateMany).toHaveBeenCalledTimes(1);
      expect(updateMany).toHaveBeenCalledWith({
        where: { memberUid: 'member-1', uid: 'import-1' },
        data: expect.objectContaining({ status: 'FAILED', errorCode: 'PARSE_FAILED' }),
      });
    });

    it('is logged with its own code and no text', async () => {
      generateObjectMock.mockImplementation(hang);
      await parse();
      expect(lines()[0]).toMatchObject({
        outcome: 'MODEL_ERROR',
        error: 'CvModelTimeoutError',
        code: 'MODEL_TIMEOUT',
        finishReason: null,
        ms: 30_000,
      });
      expect(error).toHaveBeenCalledWith(
        'CV parse error for import-1: {"error":"CvModelTimeoutError","code":"MODEL_TIMEOUT"}'
      );
      expect(JSON.stringify([...info.mock.calls, ...error.mock.calls])).not.toMatch(/Ada|Gard|Made Up|roses/);
    });

    it('is not a call of 29 seconds, whose answer is saved', async () => {
      generateObjectMock.mockImplementation(after(29_000, FOUND));
      await parse();
      expect(callTimes).toEqual([0]);
      expect(statuses()).toEqual(['SUCCEEDED']);
    });

    it('leaves no timer behind, also after an error', async () => {
      generateObjectMock.mockRejectedValueOnce(unavailable()).mockResolvedValue(FOUND);
      await parse();
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('the log', () => {
    const base = { memberUid: 'member-1', importUid: 'import-1', textLength: CV_TEXT.length, model: 'claude-sonnet-5-5' };

    it('has one line per read with the counts', async () => {
      const incomplete = { ...JOB, title: ' ' };
      generateObjectMock
        .mockResolvedValueOnce(answer({ ...EMPTY, skills: ['Pruning'], experiences: [incomplete] }))
        .mockResolvedValueOnce(answer({ ...EMPTY, skills: ['Pruning', 'Digging'], experiences: [JOB, incomplete] }));
      await parse();
      const ms = expect.any(Number);
      expect(lines()).toEqual([
        {
          ...base,
          attempt: 1,
          kind: 'first-read',
          outcome: 'NO_JOBS',
          jobsFound: 1,
          jobsKept: 0,
          skills: 1,
          finishReason: 'stop',
          ms,
        },
        {
          ...base,
          attempt: 2,
          kind: 'second-read',
          outcome: 'JOBS_FOUND',
          jobsFound: 2,
          jobsKept: 1,
          skills: 2,
          finishReason: 'stop',
          ms,
        },
      ]);
    });

    it('has a line for an invalid answer, an API error and a PDF that cannot be read', async () => {
      generateObjectMock
        .mockRejectedValueOnce(named('AI_NoObjectGeneratedError'))
        .mockRejectedValueOnce(named('AI_APICallError', { isRetryable: false, statusCode: 400 }));
      await parse();
      extractPdfTextMock.mockResolvedValueOnce('');
      await parse();
      extractPdfTextMock.mockRejectedValueOnce(named('PdfError'));
      await parse();
      expect(lines()).toMatchObject([
        { attempt: 1, outcome: 'INVALID_ANSWER', error: 'AI_NoObjectGeneratedError', jobsFound: null, jobsKept: null },
        { attempt: 2, outcome: 'MODEL_ERROR', error: 'AI_APICallError', httpStatus: 400 },
        { attempt: 0, kind: null, outcome: 'UNREADABLE_PDF', textLength: 0 },
        { attempt: 0, kind: null, outcome: 'PDF_ERROR', textLength: null, error: 'PdfError' },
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
          'a connection lost inside the answer',
          async () => {
            const cause = Object.assign(new Error(LEAK), { cause: { code: 'ECONNRESET' } });
            throw apiError({ statusCode: 200, cause });
          },
          { outcome: 'MODEL_ERROR', finishReason: null, httpStatus: 200, code: 'ECONNRESET' },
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
          kind: 'first-read',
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
