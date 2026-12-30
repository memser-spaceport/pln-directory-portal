// `ai` ships ESM that this jest config cannot load.
jest.mock('ai', () => ({ generateObject: jest.fn() }));
jest.mock('../shared/ai-provider.service', () => ({ AiProviderService: jest.fn() }));
jest.mock('./summary-generate', () => ({ generateCandidateSummary: jest.fn() }));

import { Logger } from '@nestjs/common';
import { generateObject } from 'ai';
import { MemberCvImportStatus } from '@prisma/client';
import { InMemoryPrisma } from '../pl-events/fixtures/in-memory-prisma';
import {
  CANDIDATE_SUMMARY_PROMPT_VERSION,
  SUMMARY_CALLS_PER_DAY,
  SUMMARY_QUICK_RETRY_MS,
  SUMMARY_SWEEP_LIMIT,
} from './candidate-ai-summaries.constants';
import { CandidateAiSummariesService } from './candidate-ai-summaries.service';
import { generateCandidateSummary } from './summary-generate';
import { buildSummaryInput, SummaryMember } from './summary-input';

type Row = Record<string, any>;

const generate = generateCandidateSummary as jest.Mock;
const realSetImmediate = global.setImmediate;
const START = new Date('2026-12-22T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const SUMMARY = { brief: 'Backend engineer who writes payment services in Go.', points: ['Works on the ledger.'] };
const GOOD = { ok: true, summary: SUMMARY, model: 'model-1', inputTokens: 900, outputTokens: 60 };
const bad = (errorCode: string) => ({ ok: false, errorCode, model: 'model-1', inputTokens: 100, outputTokens: 10 });

const POLICY = [{ policy: { code: 'job_aspirant' } }];

function member(overrides: Row = {}): Row {
  return {
    uid: 'm1',
    name: 'Tomasz Wrzesniak',
    bio: '<p>I write backend services in Go.</p>',
    linkedinHandler: null,
    githubHandler: null,
    twitterHandler: null,
    telegramHandler: null,
    discordHandler: null,
    blueskyHandler: null,
    deletedAt: null,
    jobSearchStatus: null,
    memberApproval: { state: 'APPROVED' },
    policyAssignmentsV2: POLICY,
    ...overrides,
  };
}

const cv = (overrides: Row = {}): Row => ({
  uid: 'cv1',
  memberUid: 'm1',
  status: MemberCvImportStatus.SUCCEEDED,
  uploadedAt: START,
  updatedAt: START,
  payload: { role: 'Backend Engineer', skills: ['Go', 'Kafka'], experiences: [] },
  ...overrides,
});

/** The fake hands out rows that change later. A real read does not. */
function structuredCloneOf(row: Row): Row {
  return { ...row, aiSummary: { ...row.aiSummary } };
}

function setup(members: Row[] = [member()], summaries: Row[] = [], cvs: Row[] = []) {
  const db = new InMemoryPrisma({ member: members, memberAiSummary: summaries, memberCvImport: cvs });
  const prisma = db.client() as any;
  const service = new CandidateAiSummariesService(prisma, {} as never);
  const row = (memberUid = 'm1') => db.all('memberAiSummary').find((item) => item.memberUid === memberUid);
  /** When each model call was written down, in hours after START. */
  const callHours = () =>
    db
      .all('memberAiSummaryCall')
      .map(({ calledAt }) => (calledAt.getTime() - START.getTime()) / HOUR)
      .sort((a, b) => a - b);
  return { db, prisma, service, row, callHours };
}

/** The hash the service works out for a member of the fixtures. */
function hashOf(of: Row, cvImport: Row | null = null): string {
  const { input } = buildSummaryInput({ experiences: [], cvImport, ...of } as unknown as SummaryMember, new Date());
  if (!input) throw new Error('the fixture has no source');
  return input.inputHash;
}

const readyRow = (of: Row = member(), overrides: Row = {}): Row => ({
  memberUid: of.uid,
  source: 'PROFILE',
  status: 'READY',
  inputHash: hashOf(of),
  promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
  brief: 'The brief that is stored.',
  points: [],
  attempts: 0,
  providerFailures: 0,
  nextAttemptAt: null,
  claimToken: null,
  claimedUntil: null,
  ...overrides,
});

describe('CandidateAiSummariesService', () => {
  const savedEnv = { ...process.env };
  let logged: jest.SpyInstance;

  beforeEach(() => {
    process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
    process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'all';
    logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.useFakeTimers('modern');
    // Only the clock is faked: the sweep waits on it.
    global.setImmediate = realSetImmediate;
    jest.setSystemTime(START);
    generate.mockReset();
    generate.mockResolvedValue(GOOD);
  });
  afterEach(() => {
    jest.useRealTimers();
    logged.mockRestore();
    process.env = { ...savedEnv };
  });

  describe('refresh', () => {
    it('makes and stores the summary of a parsed CV', async () => {
      const { service, row } = setup([member()], [], [cv()]);
      await expect(service.refresh('m1')).resolves.toBe('generated');
      expect(generate).toHaveBeenCalledTimes(1);
      expect(generate.mock.calls[0][1].source).toBe('CV');
      expect(row()).toMatchObject({
        source: 'CV',
        status: 'READY',
        inputHash: hashOf(member(), cv()),
        promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
        ...SUMMARY,
        model: 'model-1',
        inputTokens: 900,
        outputTokens: 60,
        generatedAt: START,
        attempts: 0,
        nextAttemptAt: null,
        errorCode: null,
        claimToken: null,
        claimedUntil: null,
      });
    });

    it('makes no call when the text is the same, and one when it changed', async () => {
      const { service, db } = setup();
      await service.refresh('m1');
      await expect(service.refresh('m1')).resolves.toBe('up-to-date');
      expect(generate).toHaveBeenCalledTimes(1);
      db.all('member')[0].bio = 'I write compilers.';
      await expect(service.refresh('m1')).resolves.toBe('generated');
      expect(generate).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['not a Job Aspirant', { policyAssignmentsV2: [{ policy: { code: 'other' } }] }],
      ['not looking', { jobSearchStatus: 'NOT_LOOKING' }],
      ['rejected', { memberApproval: { state: 'REJECTED' } }],
      ['deleted', { deletedAt: START }],
    ])('makes no call for a member who is %s', async (_label, overrides) => {
      const { service, row } = setup([member(overrides)]);
      await expect(service.refresh('m1')).resolves.toBe('not-a-candidate');
      expect(generate).not.toHaveBeenCalled();
      expect(row()).toBeUndefined();
    });

    it('deletes the row when the source is gone', async () => {
      const { service, row } = setup([member({ bio: null })], [readyRow()]);
      await expect(service.refresh('m1')).resolves.toBe('no-source');
      expect(row()).toBeUndefined();
      expect(generate).not.toHaveBeenCalled();
    });

    it('two runs at the same time make one call', async () => {
      const { service, row } = setup();
      const outcomes = await Promise.all([service.refresh('m1'), service.refresh('m1')]);
      expect(outcomes.sort()).toEqual(['generated', 'running']);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(row()?.status).toBe('READY');
    });

    it('two runs at the same time make one call when a row exists', async () => {
      const { service } = setup([member()], [readyRow(member(), { inputHash: 'of an older bio' })]);
      const outcomes = await Promise.all([service.refresh('m1'), service.refresh('m1')]);
      expect(outcomes.sort()).toEqual(['generated', 'running']);
      expect(generate).toHaveBeenCalledTimes(1);
    });

    it('holds the member for 2 minutes, then another run may take over', async () => {
      const { service, row } = setup();
      let finish: (value: unknown) => void = () => undefined;
      generate.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      const slow = service.refresh('m1');
      await new Promise((resolve) => setImmediate(resolve));
      expect(row()).toMatchObject({ status: 'RUNNING', attempts: 1 });

      jest.setSystemTime(START.getTime() + 2 * 60_000 - 1);
      await expect(service.refresh('m1')).resolves.toBe('running');
      jest.setSystemTime(START.getTime() + 2 * 60_000);
      await expect(service.refresh('m1')).resolves.toBe('generated');

      // The slow run comes back last: its claim is gone, so it must not overwrite the newer answer.
      finish({ ...GOOD, summary: { brief: 'The late answer.', points: [] } });
      await expect(slow).resolves.toBe('dropped');
      expect(row()?.brief).toBe(SUMMARY.brief);
    });

    it('drops the answer when the CV was removed during the call', async () => {
      const { service, row, db, prisma } = setup([member({ bio: null })], [], [cv()]);
      generate.mockImplementationOnce(async () => {
        await prisma.memberAiSummary.deleteMany({ where: { memberUid: 'm1' } });
        await prisma.memberCvImport.deleteMany({ where: { memberUid: 'm1' } });
        return GOOD;
      });
      await expect(service.refresh('m1')).resolves.toBe('dropped');
      expect(row()).toBeUndefined();
      expect(db.all('memberAiSummary')).toEqual([]);
    });

    it('runs once more when the text changed during the call', async () => {
      const { service, row, db } = setup();
      const edited = member({ bio: 'I write compilers.' });
      generate.mockImplementationOnce(async () => {
        db.all('member')[0].bio = edited.bio;
        return GOOD;
      });
      const second = { brief: 'Compiler engineer who writes language tools.', points: [] };
      generate.mockResolvedValueOnce({ ...GOOD, summary: second });
      await expect(service.refresh('m1')).resolves.toBe('generated');
      expect(generate).toHaveBeenCalledTimes(2);
      expect(row()).toMatchObject({ status: 'READY', inputHash: hashOf(edited), ...second });
    });

    describe('failures', () => {
      it('asks a second time after a rejected answer and adds the tokens up', async () => {
        const { service, row } = setup();
        generate.mockResolvedValueOnce(bad('SCORE_OR_FIT'));
        await expect(service.refresh('m1')).resolves.toBe('generated');
        expect(generate).toHaveBeenCalledTimes(2);
        expect(row()).toMatchObject({ status: 'READY', inputTokens: 1000, outputTokens: 70, errorCode: null });
      });

      it.each(['MODEL_ERROR', 'MODEL_TIMEOUT', 'EMPTY_SUMMARY'])(
        'does not ask again at once after %s',
        async (code) => {
          const { service, row } = setup();
          generate.mockResolvedValue(bad(code));
          await expect(service.refresh('m1')).resolves.toBe('failed');
          expect(generate).toHaveBeenCalledTimes(1);
          expect(row()).toMatchObject({ status: 'FAILED', errorCode: code, brief: null, points: [], claimToken: null });
        }
      );

      it('waits 1 h, 6 h and 24 h after rejected answers, then stops until the text changes', async () => {
        const { service, row, db } = setup();
        generate.mockResolvedValue(bad('SCORE_OR_FIT'));
        await expect(service.refresh('m1')).resolves.toBe('failed');
        for (const hours of [1, 6, 24]) {
          const failedAt = Date.now();
          jest.setSystemTime(failedAt + hours * HOUR - 1);
          await expect(service.refresh('m1')).resolves.toBe('waiting');
          jest.setSystemTime(failedAt + hours * HOUR);
          await expect(service.refresh('m1')).resolves.toBe('failed');
        }
        // Each run asks twice.
        expect(generate).toHaveBeenCalledTimes(8);
        jest.setSystemTime(Date.now() + 1000 * HOUR);
        await expect(service.refresh('m1')).resolves.toBe('given-up');
        expect(generate).toHaveBeenCalledTimes(8);

        db.all('member')[0].bio = 'I write compilers.';
        await expect(service.refresh('m1')).resolves.toBe('failed');
        expect(row()).toMatchObject({ attempts: 1 });
      });

      it.each(['MODEL_ERROR', 'MODEL_TIMEOUT'])(
        'keeps trying once a day after %s, and makes the summary when the provider is back',
        async (code) => {
          const { service, row } = setup();
          generate.mockResolvedValue(bad(code));
          await expect(service.refresh('m1')).resolves.toBe('failed');
          for (const hours of [1, 6, 24, 24, 24, 24, 24]) {
            const failedAt = Date.now();
            jest.setSystemTime(failedAt + hours * HOUR - 1);
            await expect(service.refresh('m1')).resolves.toBe('waiting');
            jest.setSystemTime(failedAt + hours * HOUR);
            await expect(service.refresh('m1')).resolves.toBe('failed');
          }
          expect(generate).toHaveBeenCalledTimes(8);
          expect(row()).toMatchObject({ status: 'FAILED', attempts: 0, providerFailures: 8 });

          generate.mockResolvedValue(GOOD);
          jest.setSystemTime(Date.now() + 24 * HOUR);
          await expect(service.refresh('m1')).resolves.toBe('generated');
          expect(row()).toMatchObject({ status: 'READY', attempts: 0, providerFailures: 0, errorCode: null });
        }
      );

      it('a provider failure between rejected answers takes and gives back no attempt', async () => {
        const { service, row } = setup();
        const states: unknown[] = [];
        for (const code of ['SCORE_OR_FIT', 'MODEL_ERROR', 'MODEL_ERROR', 'SCORE_OR_FIT']) {
          generate.mockResolvedValue(bad(code));
          await expect(service.refresh('m1')).resolves.toBe('failed');
          const { attempts, providerFailures, nextAttemptAt } = row() as Row;
          states.push([attempts, providerFailures, (nextAttemptAt.getTime() - Date.now()) / HOUR]);
          jest.setSystemTime(Date.now() + 48 * HOUR);
        }
        expect(states).toEqual([
          [1, 0, 1],
          [1, 1, 1],
          [1, 2, 6],
          [2, 0, 6],
        ]);
      });

      it('counts a run as an attempt when the provider fails after a rejected answer', async () => {
        const { service, row } = setup();
        generate.mockResolvedValueOnce(bad('SCORE_OR_FIT')).mockResolvedValueOnce(bad('MODEL_ERROR'));
        await expect(service.refresh('m1')).resolves.toBe('failed');
        expect(row()).toMatchObject({ errorCode: 'SCORE_OR_FIT', attempts: 1, providerFailures: 0, inputTokens: 200 });
      });

      it('an edit starts the provider retries again', async () => {
        const { service, row, db } = setup();
        generate.mockResolvedValue(bad('MODEL_ERROR'));
        await service.refresh('m1');
        db.all('member')[0].bio = 'I write compilers.';
        await expect(service.refresh('m1')).resolves.toBe('failed');
        expect(row()).toMatchObject({ providerFailures: 1 });
      });

      it('two runs at the same time make one call after a provider failure', async () => {
        const { service } = setup(
          [member()],
          [readyRow(member(), { status: 'FAILED', providerFailures: 1, nextAttemptAt: START })]
        );
        generate.mockResolvedValue(bad('MODEL_ERROR'));
        const outcomes = await Promise.all([service.refresh('m1'), service.refresh('m1')]);
        expect(outcomes.sort()).toEqual(['failed', 'running']);
        expect(generate).toHaveBeenCalledTimes(1);
      });

      it('does not start from a row that another run has changed since it was read', async () => {
        const { service, row, prisma } = setup(
          [member()],
          [readyRow(member(), { status: 'FAILED', providerFailures: 1, nextAttemptAt: START })]
        );
        // Another run fails and lets go between the read and the claim. Only its failure count shows that.
        const read = prisma.member.findFirst;
        prisma.member.findFirst = async (args: unknown) => {
          const found = structuredCloneOf(await read(args));
          Object.assign(row() as Row, { providerFailures: 2, nextAttemptAt: new Date(START.getTime() + 6 * HOUR) });
          return found;
        };
        await expect(service.refresh('m1')).resolves.toBe('running');
        expect(generate).not.toHaveBeenCalled();
      });

      it('gives up at once when the model found no work in the text', async () => {
        const { service } = setup();
        generate.mockResolvedValue(bad('EMPTY_SUMMARY'));
        await service.refresh('m1');
        jest.setSystemTime(START.getTime() + 1000 * HOUR);
        await expect(service.refresh('m1')).resolves.toBe('given-up');
      });

      it('starts again with a new prompt', async () => {
        const { service } = setup(
          [member()],
          [readyRow(member(), { status: 'FAILED', attempts: 4, promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION - 1 })]
        );
        await expect(service.refresh('m1')).resolves.toBe('generated');
      });

      it('logs the uid and the code, never the text of the model', async () => {
        const { service } = setup();
        const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
        const violations = [{ code: 'MEMBER_NAME', match: 'Tomasz is great' }];
        generate.mockResolvedValue({ ...bad('MEMBER_NAME'), rejected: { output: null, violations } });
        await service.refresh('m1');
        expect(warn.mock.calls).toEqual([['candidate summary of m1 failed: MEMBER_NAME, run 1']]);
      });
    });

    describe('the quick retry when the provider is busy', () => {
      const BUSY = { ...bad('MODEL_ERROR'), isRetryable: true, inputTokens: null, outputTokens: null };
      const settle = async () => {
        for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => realSetImmediate(resolve));
      };
      /** Runs to the end, with the waits of the retry in between. */
      const run = async (service: CandidateAiSummariesService) => {
        const outcome = service.refresh('m1');
        for (let wait = 0; wait < 3; wait += 1) {
          await settle();
          jest.advanceTimersByTime(SUMMARY_QUICK_RETRY_MS);
        }
        return outcome;
      };

      it('makes the summary with a second call in the same run, and counts both calls', async () => {
        const { service, row, callHours } = setup();
        generate.mockResolvedValueOnce(BUSY);
        await expect(run(service)).resolves.toBe('generated');
        expect(generate).toHaveBeenCalledTimes(2);
        expect(callHours()).toHaveLength(2);
        expect(row()).toMatchObject({ status: 'READY', attempts: 0, providerFailures: 0, errorCode: null });
      });

      it('waits first, and does not wait twice', async () => {
        const { service } = setup();
        generate.mockResolvedValue(BUSY);
        const outcome = service.refresh('m1');
        await settle();
        jest.advanceTimersByTime(SUMMARY_QUICK_RETRY_MS - 1);
        await settle();
        expect(generate).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1);
        await expect(outcome).resolves.toBe('failed');
        expect(generate).toHaveBeenCalledTimes(2);
      });

      it('goes to the 1 hour wait as one provider failure when the retry fails too', async () => {
        const { service, row, callHours } = setup();
        generate.mockResolvedValue(BUSY);
        await expect(run(service)).resolves.toBe('failed');
        expect(callHours()).toHaveLength(2);
        expect(row()).toMatchObject({ status: 'FAILED', errorCode: 'MODEL_ERROR', attempts: 0, providerFailures: 1 });
        const { nextAttemptAt } = row() as Row;
        expect(nextAttemptAt.getTime()).toBe(START.getTime() + SUMMARY_QUICK_RETRY_MS + HOUR);
      });

      it('is one for the whole run, also when the second question meets a busy provider', async () => {
        const { service, row } = setup();
        generate.mockResolvedValueOnce(BUSY).mockResolvedValueOnce(bad('SCORE_OR_FIT')).mockResolvedValue(BUSY);
        await expect(run(service)).resolves.toBe('failed');
        expect(generate).toHaveBeenCalledTimes(3);
        expect(row()).toMatchObject({ errorCode: 'SCORE_OR_FIT', attempts: 1, providerFailures: 0 });
      });

      it('helps the second question', async () => {
        const { service } = setup();
        generate.mockResolvedValueOnce(bad('SCORE_OR_FIT')).mockResolvedValueOnce(BUSY);
        await expect(run(service)).resolves.toBe('generated');
        expect(generate).toHaveBeenCalledTimes(3);
      });

      it('is not made when the member has no call left', async () => {
        const { service, prisma, row } = setup();
        for (let slot = 0; slot < 5; slot += 1) {
          await prisma.memberAiSummaryCall.create({ data: { memberUid: 'm1', slot, calledAt: START } });
        }
        generate.mockResolvedValue(BUSY);
        await expect(run(service)).resolves.toBe('failed');
        expect(generate).toHaveBeenCalledTimes(1);
        expect(row()).toMatchObject({ errorCode: 'MODEL_ERROR', providerFailures: 1, claimToken: null });
      });
    });

    describe('the log line of a model call', () => {
      const PREFIX = 'candidate summary call: ';
      const lines = () => logged.mock.calls.map(([, text]) => String(text)).filter((text) => text.startsWith(PREFIX));
      const parsed = () => lines().map((text) => JSON.parse(text.slice(PREFIX.length)));

      it('has the uid, input hash, model, tokens, time, outcome and attempt of every call', async () => {
        const { service } = setup();
        generate.mockImplementationOnce(async () => {
          jest.setSystemTime(Date.now() + 1234);
          return bad('SCORE_OR_FIT');
        });
        await service.refresh('m1');
        const call = { memberUid: 'm1', input: hashOf(member()).slice(0, 12), model: 'model-1', attempt: 1 };
        expect(parsed()).toEqual([
          { ...call, inputTokens: 100, outputTokens: 10, ms: 1234, outcome: 'SCORE_OR_FIT', ask: 1 },
          { ...call, inputTokens: 900, outputTokens: 60, ms: 0, outcome: 'READY', ask: 2 },
        ]);
      });

      describe('of an answer that the real checks reject', () => {
        const JOB = { title: 'Analyst', company: 'Saltmarsh Analytics', description: 'Keeps the Kafka pipelines.' };
        const parsedCv = cv({
          payload: {
            role: 'Analyst',
            skills: ['Kafka'],
            experiences: [{ ...JOB, startDate: '2021-05', endDate: null, isCurrent: true }],
          },
        });
        const askWith = async (answer: { brief: string; points: string[] }) => {
          const { prisma } = setup([member()], [], [parsedCv]);
          const aiProvider = { getResponsesModel: () => ({ doGenerate: jest.fn() }) };
          (generateObject as jest.Mock).mockResolvedValue({ object: answer, usage: {} });
          generate.mockImplementation(jest.requireActual('./summary-generate').generateCandidateSummary);
          await new CandidateAiSummariesService(prisma, aiProvider as never).refresh('m1');
        };
        const BRIEF = 'Analyst at Saltmarsh Analytics since 2021, Kafka.';
        const LONG = `Keeps the Kafka pipelines at Saltmarsh Analytics${' and more of them'.repeat(9)}.`;

        it('has every code once and all lengths', async () => {
          await askWith({
            brief: BRIEF,
            points: [LONG, 'Kafka.', 'Builds the Kafka pipelines at Saltmarsh Analytics for 7 years.'],
          });
          const rejected = {
            outcome: 'POINT_LENGTH',
            codes: ['POINT_LENGTH', 'TIME_NOT_IN_DATA', 'METRIC_OR_AWARD', 'VERB_NOT_IN_JOB', 'NAME_NOT_IN_SOURCE'],
            briefLength: 49,
            pointLengths: [LONG.length, 6, 62],
            timeMisses: [{ cause: 'not-a-known-time', employerStart: true }],
          };
          expect(parsed()).toMatchObject([
            { ...rejected, ask: 1 },
            { ...rejected, ask: 2 },
          ]);
        });

        it('has one cause for each text with a wrong time, in fixed words only', async () => {
          await askWith({
            brief: BRIEF,
            points: [
              'Has worked since 2021 and keeps pipelines.',
              'Keeps the Kafka pipelines at Saltmarsh Analytics.',
              'Has worked for 7 years at Saltmarsh.',
            ],
          });
          expect(parsed()[0].timeMisses).toEqual([
            { cause: 'no-employer', employerStart: false },
            { cause: 'not-a-known-time', employerStart: false },
          ]);
        });

        it('has no cause when no time is wrong', async () => {
          await askWith({ brief: BRIEF, points: ['Kafka.'] });
          expect(parsed()[0]).toMatchObject({ codes: ['POINT_LENGTH'] });
          expect(parsed()[0]).not.toHaveProperty('timeMisses');
        });

        it('has the codes and no lengths when the shape is wrong', async () => {
          await askWith({ brief: BRIEF } as never);
          expect(parsed()[0]).toMatchObject({ outcome: 'INVALID_SHAPE', codes: ['INVALID_SHAPE'] });
          expect(parsed()[0]).not.toHaveProperty('pointLengths');
        });

        it('has no codes when the answer passes', async () => {
          await askWith({ brief: BRIEF, points: ['Keeps the Kafka pipelines at Saltmarsh Analytics.'] });
          expect(parsed()).toHaveLength(1);
          expect(Object.keys(parsed()[0]).sort()).toEqual(
            'ask attempt input inputTokens memberUid model ms outcome outputTokens'.split(' ')
          );
        });

        it('has no text of the answer or the CV, at any log level', async () => {
          const levels = (['warn', 'error', 'debug', 'verbose'] as const).map((level) =>
            jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined)
          );
          await askWith({
            brief: 'Tomasz Wrzesniak is an ideal hire, 9/10, tomasz@mail.example.',
            points: [LONG, 'Builds **Kafka** at Globex for 7 years, he is senior and excellent.', 'Led 5 teams.'],
          });
          const all = [logged, ...levels].flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call)));
          levels.forEach((spy) => spy.mockRestore());
          expect(parsed()[0].codes.length).toBeGreaterThan(8);
          expect(all.length).toBeGreaterThanOrEqual(3);
          const words =
            'Tomasz|Wrzesniak|mail|ideal|9/10|Kafka|Saltmarsh|Analyst|pipelines|more|Globex|7 years|senior|excellent|Led|teams|Builds|\\*';
          expect(all.join('\n')).not.toMatch(new RegExp(words));
        });
      });

      it.each(['MODEL_ERROR', 'MODEL_TIMEOUT', 'EMPTY_SUMMARY'])('is written once for %s', async (code) => {
        const { service } = setup();
        generate.mockResolvedValue({ ...bad(code), inputTokens: null, outputTokens: null });
        await service.refresh('m1');
        expect(parsed()).toMatchObject([{ outcome: code, inputTokens: null, outputTokens: null, attempt: 1, ask: 1 }]);
      });

      it('tells the answers for two texts of one member apart', async () => {
        const { service, db, row } = setup();
        await service.refresh('m1');
        const first = row()?.inputHash.slice(0, 12);
        db.all('member')[0].bio = 'I write compilers.';
        await service.refresh('m1');
        const second = row()?.inputHash.slice(0, 12);
        expect(second).not.toBe(first);
        expect(parsed().map(({ input, outcome }) => [input, outcome])).toEqual([
          [first, 'READY'],
          [second, 'READY'],
        ]);
      });

      it('counts the attempts of the row', async () => {
        const { service } = setup();
        generate.mockResolvedValue(bad('SCORE_OR_FIT'));
        await service.refresh('m1');
        jest.setSystemTime(START.getTime() + HOUR);
        await service.refresh('m1');
        expect(parsed().map(({ attempt, ask }) => [attempt, ask])).toEqual([
          [1, 1],
          [1, 2],
          [2, 1],
          [2, 2],
        ]);
      });

      it('has no name, no source text and no text of the model, accepted or rejected', async () => {
        const { service } = setup([member()], [], [cv()]);
        const output = { brief: 'Tomasz is a top candidate.', points: [] };
        generate.mockResolvedValueOnce({
          ...bad('NAME_IN_TEXT'),
          rejected: { output, violations: [{ code: 'MEMBER_NAME', match: 'Tomasz' }] },
        });
        await service.refresh('m1');
        expect(lines()).toHaveLength(2);
        const text = lines().join('\n');
        for (const secret of [
          'Tomasz',
          'Wrzesniak',
          'Kafka',
          'Backend Engineer',
          'backend services',
          'top candidate',
        ]) {
          expect(text).not.toContain(secret);
        }
        expect(text).not.toContain(SUMMARY.brief);
        expect(text).not.toContain(SUMMARY.points[0]);
      });
    });

    describe('a new prompt over a summary that is shown', () => {
      const old = () => readyRow(member(), { promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION - 1 });

      it('keeps showing the old one during the call, then replaces it', async () => {
        const { service, row } = setup([member()], [old()]);
        let during: Row | undefined;
        generate.mockImplementationOnce(async () => {
          during = { ...row() };
          return GOOD;
        });
        await expect(service.refresh('m1')).resolves.toBe('generated');
        expect(during).toMatchObject({ status: 'READY', brief: 'The brief that is stored.' });
        expect(row()).toMatchObject({ ...SUMMARY, promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION });
      });

      it('does not lift the daily limit of calls: the old one stays, and the sweep takes the member up later', async () => {
        const { service, prisma, row } = setup([member()], [old()]);
        for (let slot = 0; slot < SUMMARY_CALLS_PER_DAY; slot += 1) {
          await prisma.memberAiSummaryCall.create({ data: { memberUid: 'm1', slot, calledAt: START } });
        }
        await expect(service.refresh('m1')).resolves.toBe('over-limit');
        await expect(service.sweep()).resolves.toEqual({ due: 0, outcomes: {} });
        expect(generate).not.toHaveBeenCalled();
        expect(row()).toMatchObject({ status: 'READY', brief: 'The brief that is stored.' });
        jest.setSystemTime(START.getTime() + 24 * HOUR);
        await expect(service.sweep()).resolves.toEqual({ due: 1, outcomes: { generated: 1 } });
      });

      it('keeps the old one while the provider fails, and goes on trying', async () => {
        const { service, row } = setup([member()], [old()]);
        generate.mockResolvedValue(bad('MODEL_ERROR'));
        for (const hours of [0, 1, 6, 24, 24, 24]) {
          jest.setSystemTime(Date.now() + hours * HOUR);
          await expect(service.refresh('m1')).resolves.toBe('failed');
          expect(row()).toMatchObject({ status: 'READY', brief: 'The brief that is stored.' });
        }
        generate.mockResolvedValue(GOOD);
        jest.setSystemTime(Date.now() + 24 * HOUR);
        await expect(service.refresh('m1')).resolves.toBe('generated');
      });

      const rejectFourRuns = async (service: CandidateAiSummariesService, afterEach: () => void) => {
        generate.mockResolvedValue(bad('SCORE_OR_FIT'));
        for (const hours of [0, 1, 6, 24]) {
          afterEach();
          jest.setSystemTime(Date.now() + hours * HOUR);
          await expect(service.refresh('m1')).resolves.toBe('failed');
        }
        jest.setSystemTime(Date.now() + 1000 * HOUR);
      };

      it('keeps an old one that passes the checks through every rejected answer and then stops', async () => {
        const { service, row } = setup([member()], [old()]);
        const isOldShown = () => expect(row()).toMatchObject({ status: 'READY', brief: 'The brief that is stored.' });
        await rejectFourRuns(service, isOldShown);
        isOldShown();
        expect(row()).toMatchObject({ promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION, attempts: 0 });
        await expect(service.refresh('m1')).resolves.toBe('up-to-date');
        expect(generate).toHaveBeenCalledTimes(8);
      });

      // The two differ only in the tense of the point.
      const oldCvSummary = (points: string[]) => {
        const job = { title: 'Analyst', company: 'Saltmarsh', description: 'Runs pipelines in Go.', isCurrent: true };
        const parsed = cv({ payload: { role: 'Analyst', skills: ['Go'], experiences: [job] } });
        const text = { brief: 'Analyst who runs pipelines in Go.', points };
        const row = { ...old(), ...text, source: 'CV', inputHash: hashOf(member(), parsed) };
        return { ...setup([member()], [row], [parsed]), text };
      };

      it('keeps the points of an old one that passes the checks', async () => {
        const { service, row, text } = oldCvSummary(['Works at Saltmarsh on pipelines in Go.']);
        await rejectFourRuns(service, () => expect(row()).toMatchObject({ status: 'READY', ...text }));
        expect(row()).toMatchObject({ status: 'READY', ...text, promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION });
      });

      it('drops an old one with a wrong tense after one run that finds no work in the text, and stops', async () => {
        const { service, row } = oldCvSummary(['Worked at Saltmarsh on pipelines in Go.']);
        generate.mockResolvedValue(bad('EMPTY_SUMMARY'));
        await expect(service.refresh('m1')).resolves.toBe('failed');
        expect(row()).toMatchObject({ status: 'FAILED', brief: null, points: [], errorCode: 'EMPTY_SUMMARY' });
        jest.setSystemTime(Date.now() + 1000 * HOUR);
        await expect(service.refresh('m1')).resolves.toBe('given-up');
        expect(generate).toHaveBeenCalledTimes(1);
      });

      it('drops an old one with a wrong tense after the last rejected answer, and stops', async () => {
        const { service, row, text } = oldCvSummary(['Worked at Saltmarsh on pipelines in Go.']);
        await rejectFourRuns(service, () => expect(row()).toMatchObject({ status: 'READY', ...text }));
        expect(row()).toMatchObject({
          status: 'FAILED',
          brief: null,
          points: [],
          promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
          errorCode: 'SCORE_OR_FIT',
          claimToken: null,
        });
        await expect(service.refresh('m1')).resolves.toBe('given-up');
        expect(generate).toHaveBeenCalledTimes(8);
      });
    });

    describe('the daily limit of calls', () => {
      const edit = (db: InMemoryPrisma, index: number) =>
        (db.all('member')[0].bio = `I write service number ${index}.`);

      it('is 6 in any 24 hours, however often the text changes', async () => {
        const { service, db, callHours } = setup();
        // An edit every hour for 3 days.
        for (let hour = 0; hour < 72; hour += 1) {
          jest.setSystemTime(START.getTime() + hour * HOUR);
          edit(db, hour);
          await service.refresh('m1');
          const recent = callHours().filter((at) => at > hour - 24);
          expect(recent.length).toBeLessThanOrEqual(6);
        }
        expect(SUMMARY_CALLS_PER_DAY).toBe(6);
        expect(generate).toHaveBeenCalledTimes(18);
        expect(db.all('memberAiSummaryCall')).toHaveLength(6);
      });

      it('skips the member without a change, and the sweep takes them up when a call is free', async () => {
        const { service, db, row } = setup();
        for (let index = 0; index < 6; index += 1) {
          edit(db, index);
          await expect(service.refresh('m1')).resolves.toBe('generated');
        }
        const before = { ...row() };
        edit(db, 6);
        await expect(service.refresh('m1')).resolves.toBe('over-limit');
        expect(row()).toEqual(before);
        jest.setSystemTime(START.getTime() + 24 * HOUR - 1);
        await expect(service.sweep()).resolves.toEqual({ due: 0, outcomes: {} });
        expect(generate).toHaveBeenCalledTimes(6);
        jest.setSystemTime(START.getTime() + 24 * HOUR);
        await expect(service.sweep()).resolves.toEqual({ due: 1, outcomes: { generated: 1 } });
      });

      it('holds when each new CV deletes the summary row', async () => {
        const { service, prisma, db } = setup([member()], [], [cv()]);
        for (let index = 0; index < 8; index += 1) {
          await prisma.memberAiSummary.deleteMany({ where: { memberUid: 'm1' } });
          db.all('memberCvImport')[0].payload = { role: `Engineer ${index}`, skills: ['Go'], experiences: [] };
          await service.refresh('m1');
        }
        expect(generate).toHaveBeenCalledTimes(6);
      });

      it('counts the second question of a run, and makes none when it was the last call', async () => {
        const { service, db, row } = setup();
        for (let index = 0; index < 5; index += 1) {
          edit(db, index);
          await service.refresh('m1');
        }
        edit(db, 5);
        generate.mockResolvedValue(bad('SCORE_OR_FIT'));
        await expect(service.refresh('m1')).resolves.toBe('failed');
        expect(generate).toHaveBeenCalledTimes(6);
        expect(row()).toMatchObject({ status: 'FAILED', errorCode: 'SCORE_OR_FIT', attempts: 1, claimToken: null });
      });

      it("is each member's own", async () => {
        const { service, db } = setup([member(), member({ uid: 'm2' })]);
        for (let index = 0; index < 7; index += 1) {
          edit(db, index);
          await service.refresh('m1');
        }
        await expect(service.refresh('m2')).resolves.toBe('generated');
      });

      it('lets go of the member when another run takes the last call first', async () => {
        const { service, prisma, row } = setup();
        // The other run takes every slot after this one has read that all are free.
        const findMany = prisma.memberAiSummaryCall.findMany;
        prisma.memberAiSummaryCall.findMany = async (args: unknown) => {
          const calls = await findMany(args);
          for (let slot = 0; slot < 6; slot += 1) {
            await prisma.memberAiSummaryCall.create({ data: { memberUid: 'm1', slot, calledAt: START } });
          }
          return calls;
        };
        await expect(service.refresh('m1')).resolves.toBe('over-limit');
        expect(generate).not.toHaveBeenCalled();
        expect(row()).toMatchObject({ claimToken: null, claimedUntil: null, attempts: 0 });
        prisma.memberAiSummaryCall.findMany = findMany;
        jest.setSystemTime(START.getTime() + 24 * HOUR);
        await expect(service.refresh('m1')).resolves.toBe('generated');
      });

      it('gives an old slot to one run only', async () => {
        const { service, prisma, db } = setup();
        await service.refresh('m1');
        for (let slot = 1; slot < 6; slot += 1) {
          await prisma.memberAiSummaryCall.create({ data: { memberUid: 'm1', slot, calledAt: START } });
        }
        jest.setSystemTime(START.getTime() + 24 * HOUR);
        const later = new Date();
        edit(db, 1);
        const findMany = prisma.memberAiSummaryCall.findMany;
        prisma.memberAiSummaryCall.findMany = async (args: unknown) => {
          const calls = (await findMany(args)).map((call: Row) => ({ ...call }));
          db.all('memberAiSummaryCall').forEach((call) => (call.calledAt = later));
          return calls;
        };
        await expect(service.refresh('m1')).resolves.toBe('over-limit');
        expect(generate).toHaveBeenCalledTimes(1);
      });

      it('holds while the provider is down for a week, with a quick retry in each run', async () => {
        const { service } = setup();
        const calls: number[] = [];
        generate.mockImplementation(async () => {
          calls.push(Date.now());
          return { ...bad('MODEL_ERROR'), isRetryable: true };
        });
        for (let hour = 0; hour < 24 * 7; hour += 1) {
          jest.setSystemTime(START.getTime() + hour * HOUR);
          const sweep = service.sweep();
          for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => realSetImmediate(resolve));
          jest.advanceTimersByTime(SUMMARY_QUICK_RETRY_MS);
          await sweep;
        }
        // Nine runs of two calls.
        expect(calls).toHaveLength(18);
        const inOneDay = calls.map((from) => calls.filter((at) => at >= from && at < from + 24 * HOUR).length);
        expect(Math.max(...inOneDay)).toBe(6);
      });
    });
  });

  describe('sweep', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        member({ uid: `m${index}`, bio: `I write service number ${index}.` })
      );

    it('makes at most 40 a run, two at a time, and the next run goes on', async () => {
      const { service, db } = setup(many(SUMMARY_SWEEP_LIMIT + 5));
      let open = 0;
      let most = 0;
      generate.mockImplementation(async () => {
        open += 1;
        most = Math.max(most, open);
        await new Promise((resolve) => setImmediate(resolve));
        open -= 1;
        return GOOD;
      });
      await expect(service.sweep()).resolves.toEqual({
        due: SUMMARY_SWEEP_LIMIT + 5,
        outcomes: { generated: SUMMARY_SWEEP_LIMIT },
      });
      expect(most).toBe(2);
      await expect(service.sweep()).resolves.toEqual({ due: 5, outcomes: { generated: 5 } });
      expect(db.all('memberAiSummary')).toHaveLength(SUMMARY_SWEEP_LIMIT + 5);
      await expect(service.sweep()).resolves.toEqual({ due: 0, outcomes: {} });
    });

    it('runs only the members on the list, also when more than 40 others are due before them', async () => {
      process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'm24, m23';
      const { service, db } = setup(many(SUMMARY_SWEEP_LIMIT + 5));
      await expect(service.sweep()).resolves.toEqual({ due: 2, outcomes: { generated: 2 } });
      expect(
        db
          .all('memberAiSummary')
          .map((item) => item.memberUid)
          .sort()
      ).toEqual(['m23', 'm24']);
    });

    it('deletes the rows of members who left for good and keeps those who are not looking', async () => {
      const people = [
        member({ uid: 'stays' }),
        member({ uid: 'paused', jobSearchStatus: 'NOT_LOOKING' }),
        member({ uid: 'deleted', deletedAt: START }),
        member({ uid: 'rejected', memberApproval: { state: 'REJECTED' } }),
        member({ uid: 'no-policy', policyAssignmentsV2: [] }),
      ];
      const { service, db } = setup(
        people,
        people.map((person) => readyRow(person))
      );
      await service.sweep();
      expect(db.all('memberAiSummary').map((item) => item.memberUid)).toEqual(['stays', 'paused']);
      expect(generate).not.toHaveBeenCalled();
    });

    it('deletes a row with no source left', async () => {
      const { service, row } = setup([member({ bio: null })], [readyRow()]);
      await expect(service.sweep()).resolves.toEqual({ due: 1, outcomes: { 'no-source': 1 } });
      expect(row()).toBeUndefined();
    });

    it('finishes what a restart cut off, but not while the claim holds', async () => {
      const claimedUntil = new Date(START.getTime() + 60_000);
      const { service, row } = setup(
        [member()],
        [readyRow(member(), { status: 'RUNNING', brief: null, attempts: 1, claimToken: 'gone', claimedUntil })]
      );
      await expect(service.sweep()).resolves.toEqual({ due: 0, outcomes: {} });
      jest.setSystemTime(claimedUntil);
      await expect(service.sweep()).resolves.toEqual({ due: 1, outcomes: { generated: 1 } });
      expect(row()?.status).toBe('READY');
    });

    it('goes on when one member breaks', async () => {
      const { service } = setup(many(3));
      jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
      generate.mockRejectedValueOnce(new Error('db down'));
      await expect(service.sweep()).resolves.toEqual({ due: 3, outcomes: { generated: 2 } });
    });
  });
});
