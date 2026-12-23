import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { generateText, streamText } from 'ai';
import {
  LABOS_AGENT_CANDIDATE_NOT_FOUND_ERROR,
  LABOS_AGENT_CANDIDATE_TURN_FIELDS,
} from 'libs/contracts/src/schema/labos-agent';
import { logInfo } from '../candidate-ai-summaries/summary-log';
import { CandidatePoolService } from '../candidate-pool/candidate-pool.service';
import { StallWatchdog } from '../husky/stall-watchdog';
import { AiProviderService } from '../shared/ai-provider.service';
import { CandidateInput, candidateInput } from './labos-agent-candidate-input';
import {
  CANDIDATE_ANSWER_SYSTEM_PROMPT,
  CANDIDATE_FOLLOW_UPS_SYSTEM_PROMPT,
  candidateAnswerPrompt,
  candidateFollowUpsPrompt,
  followUpQuestions,
} from './labos-agent-candidate-prompt';
import { LabosAgentCandidateReplies } from './labos-agent-candidate-replies';

/** The longest silence of the model before its request is aborted. */
export const CANDIDATE_STALL_TIMEOUT_MS = 30_000;

/** At the end of an answer that was cut off, as in the AI search stream. */
export const CANDIDATE_STALLED_NOTICE =
  '\n\n_The answer was cut short because the AI provider stopped responding. Please try again._';

const STEPS = ['Reading the candidate data', 'Writing the answer'];

export type CandidateTurn = {
  email: string;
  viewerUid: string;
  candidateUid: string;
  threadId: string;
  question: string;
  model: string;
  input: CandidateInput;
};

type Usage = { promptTokens?: number; completionTokens?: number };

/**
 * A chat turn about one candidate (LAB-3783). It has its own stream, so nothing of the AI search stream can reach it: no
 * tools, no thread memory, no MongoDB. The CV is text that a stranger wrote.
 */
@Injectable()
export class LabosAgentCandidateService {
  private readonly logger = new Logger(LabosAgentCandidateService.name);

  constructor(
    private readonly pool: CandidatePoolService,
    private readonly aiProvider: AiProviderService,
    private readonly replies: LabosAgentCandidateReplies
  ) {}

  /** The data of the candidate, or 404 CANDIDATE_NOT_FOUND: one body for every reason. Call it on every turn. */
  async load(email: string, candidateUid: string): Promise<CandidateInput> {
    const candidate = await this.pool.candidateForAgent(email, candidateUid);
    if (!candidate) throw new NotFoundException({ ...LABOS_AGENT_CANDIDATE_NOT_FOUND_ERROR });
    return candidateInput(candidate, new Date());
  }

  /** The C1 JSON stream. Call `load` first. */
  async stream(turn: CandidateTurn): Promise<ReadableStream> {
    const { input, question, candidateUid, viewerUid, threadId } = turn;
    const key = { candidateUid, viewerUid, threadId, hash: input.hash };
    const previousReply = await this.replies.read(key);
    const startedAt = Date.now();
    const cancel = new AbortController();
    const usage = { in: 0, out: 0 };
    const count = (used: Usage | undefined) => {
      usage.in += used?.promptTokens || 0;
      usage.out += used?.completionTokens || 0;
    };
    const encoder = new TextEncoder();

    return new ReadableStream({
      cancel: () => cancel.abort(),
      start: async (controller) => {
        const enqueue = (text: string) => {
          if (!cancel.signal.aborted) controller.enqueue(encoder.encode(text));
        };
        let outcome: 'ok' | 'cut-off' | 'stopped' | 'failed' = 'failed';
        try {
          enqueue(`{ "steps": ${JSON.stringify(STEPS)}, "content": "`);
          const emit = (text: string) => enqueue(JSON.stringify(text).slice(1, -1));
          const { text, complete } = await this.answer(turn, previousReply, cancel.signal, emit, count);
          if (cancel.signal.aborted) {
            outcome = 'stopped';
          } else if (!complete) {
            outcome = text ? 'cut-off' : 'failed';
            emit(CANDIDATE_STALLED_NOTICE);
          } else {
            outcome = 'ok';
          }

          const questions =
            outcome === 'ok'
              ? await this.followUps(turn, candidateFollowUpsPrompt(input, question, text), cancel.signal, count)
              : [];
          if (cancel.signal.aborted) outcome = 'stopped';
          if (outcome === 'ok') await this.keepReply(turn, text);
          // The member saw a part of a newer reply, so the older one is not "the last reply" any more.
          else if (text) await this.replies.forget(key);
          if (cancel.signal.aborted) {
            outcome = 'stopped';
            await this.replies.forget(key);
            return;
          }
          enqueue(
            `", ${JSON.stringify({ followUpQuestions: questions, ...LABOS_AGENT_CANDIDATE_TURN_FIELDS }).slice(1)}`
          );
          controller.close();
        } catch (error) {
          this.logger.error(`candidate turn failed: ${errorCode(error)}`);
          // Not the error itself: the controller logs what it gets.
          if (!cancel.signal.aborted) controller.error(new Error('The candidate turn failed'));
        } finally {
          logInfo(
            this.logger,
            `candidate turn: ${JSON.stringify({
              viewerUid,
              candidateUid,
              source: input.source,
              hash: input.hash.slice(0, 8),
              model: turn.model,
              tokensIn: usage.in,
              tokensOut: usage.out,
              ms: Date.now() - startedAt,
              outcome,
            })}`
          );
        }
      },
    });
  }

  private async answer(
    turn: CandidateTurn,
    previousReply: string,
    cancelled: AbortSignal,
    emit: (text: string) => void,
    count: (usage: Usage | undefined) => void
  ): Promise<{ text: string; complete: boolean }> {
    const watchdog = new StallWatchdog(this.stallTimeoutMs);
    const abortSignal = anySignal(watchdog.signal, cancelled);
    let text = '';
    let finishReason: string | undefined;
    let broken = false;
    try {
      // No `tools`: whatever the CV says, there is nothing to call.
      const { fullStream } = streamText({
        model: this.model(turn.model),
        system: CANDIDATE_ANSWER_SYSTEM_PROMPT,
        prompt: candidateAnswerPrompt(turn.input, previousReply, turn.question),
        abortSignal,
      });
      const parts = fullStream[Symbol.asyncIterator]();
      for (;;) {
        const { done, value: part } = await untilAborted(parts.next(), abortSignal);
        if (done) break;
        watchdog.touch();
        if (part.type === 'text-delta' && part.textDelta && !broken) {
          text += part.textDelta;
          emit(part.textDelta);
        } else if (part.type === 'error') {
          // Text can be lost here ("does NOT know Go"), and the stream may go on and end with `stop`. So no more text, and
          // the answer is not complete. The rest is read for the token count.
          broken = true;
          this.logger.error(`candidate turn: the answer failed: ${errorCode(part.error)}`);
        } else if (part.type === 'finish') {
          finishReason = part.finishReason;
          count(part.usage);
        }
      }
    } catch (error) {
      if (!cancelled.aborted) {
        const code = watchdog.stalled ? `no chunk for ${watchdog.timeoutMs} ms` : errorCode(error);
        this.logger.error(`candidate turn: the answer stopped: ${code}`);
      }
      return { text, complete: false };
    } finally {
      watchdog.stop();
    }
    return { text, complete: !broken && finishReason === 'stop' && text.trim().length > 0 };
  }

  /** Plain text: a structured output goes to Anthropic as a tool. No questions when the call fails: the answer is there. */
  private async followUps(
    turn: CandidateTurn,
    prompt: string,
    cancelled: AbortSignal,
    count: (usage: Usage | undefined) => void
  ): Promise<string[]> {
    const watchdog = new StallWatchdog(this.stallTimeoutMs);
    const abortSignal = anySignal(watchdog.signal, cancelled);
    try {
      const { text, usage } = await untilAborted(
        generateText({
          model: this.model(turn.model),
          system: CANDIDATE_FOLLOW_UPS_SYSTEM_PROMPT,
          prompt,
          abortSignal,
        }),
        abortSignal
      );
      count(usage);
      return followUpQuestions(text);
    } catch (error) {
      if (!cancelled.aborted) this.logger.error(`candidate turn: no follow-up questions: ${errorCode(error)}`);
      return [];
    } finally {
      watchdog.stop();
    }
  }

  /**
   * Keeps the reply, then checks the source again: a CV that was removed during the turn had its replies deleted before
   * this one was written. A removal after the check deletes this one too.
   */
  private async keepReply({ email, viewerUid, candidateUid, threadId, input }: CandidateTurn, reply: string) {
    const key = { candidateUid, viewerUid, threadId, hash: input.hash };
    await this.replies.save(key, reply);
    const hash = await this.load(email, candidateUid).then(
      (now) => now.hash,
      () => null
    );
    if (hash !== input.hash) await this.replies.forget(key);
  }

  private model(modelOverride: string) {
    return this.aiProvider.getResponsesModel(undefined, {
      useSearchGrounding: false,
      providerOverride: 'anthropic',
      modelOverride,
    });
  }

  /** A field, so a test can make it short. */
  private stallTimeoutMs = CANDIDATE_STALL_TIMEOUT_MS;
}

/** `AbortSignal.any`, which the TypeScript of this repo does not know. */
function anySignal(...signals: AbortSignal[]): AbortSignal {
  const either = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) either.abort();
    else signal.addEventListener('abort', () => either.abort(), { once: true });
  }
  return either.signal;
}

/** The result of `work`, or an error once the signal aborts: an aborted SDK promise may never settle. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error('aborted'));
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** The name and status of an error. Never its message: it can hold the request, which has the CV and the question. */
function errorCode(error: unknown): string {
  type Coded = { name?: unknown; statusCode?: unknown; lastError?: { statusCode?: unknown } | null };
  const { name, statusCode: ownStatus, lastError } = (error ?? {}) as Coded;
  // After its retries the SDK throws an AI_RetryError, which has the provider error in `lastError`.
  const statusCode = ownStatus ?? lastError?.statusCode;
  return [typeof name === 'string' ? name : 'unknown error', typeof statusCode === 'number' ? statusCode : '']
    .join(' ')
    .trim();
}
