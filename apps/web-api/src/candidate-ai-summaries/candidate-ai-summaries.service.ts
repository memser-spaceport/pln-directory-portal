import { Injectable, Logger } from '@nestjs/common';
import { MemberAiSummaryStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { eligibleAspirantWhere, leftThePoolWhere } from '../candidate-pool/candidate-pool.logic';
import { AiProviderService } from '../shared/ai-provider.service';
import { PrismaService } from '../shared/prisma.service';
import {
  CANDIDATE_SUMMARY_PROMPT_VERSION,
  candidateSummaryScope,
  SUMMARY_CALLS_PER_DAY,
  SUMMARY_CLAIM_MS,
  SUMMARY_MAX_ATTEMPTS,
  SUMMARY_QUICK_RETRY_MS,
  SUMMARY_RETRY_DELAYS_MS,
  SUMMARY_SWEEP_CONCURRENCY,
  SUMMARY_SWEEP_LIMIT,
} from './candidate-ai-summaries.constants';
import { checkSummary } from './summary-checks';
import { generateCandidateSummary, GenerateSummaryResult, RejectedSummary } from './summary-generate';
import { buildSummaryInput, SummaryInput, SummaryMember, summaryMemberSelect } from './summary-input';
import { logInfo } from './summary-log';
import { letOthersRun } from './summary-read';
import {
  failuresFor,
  hasCallLeft,
  isRecentCall,
  isShown,
  SummaryCall,
  SummaryFailures,
  SummaryRow,
  summaryRowSelect,
  summaryState,
} from './summary-state';

export type RefreshOutcome =
  | 'generated'
  | 'failed'
  /** The row went away during the call (the CV was removed or replaced), so the answer was thrown away. */
  | 'dropped'
  | 'not-a-candidate'
  | 'no-source'
  | 'up-to-date'
  | 'running'
  | 'waiting'
  | 'given-up'
  /** The member had all the calls of the last 24 hours. The sweep takes them up again when one is free. */
  | 'over-limit';

type SweepRow = SummaryMember & { aiSummary: SummaryRow | null; aiSummaryCalls: SummaryCall[] };

const refreshSelect = {
  ...summaryMemberSelect,
  aiSummary: { select: summaryRowSelect },
  aiSummaryCalls: { select: { calledAt: true } },
};

const PROVIDER_ERRORS = ['MODEL_ERROR', 'MODEL_TIMEOUT'];

/**
 * Makes and stores the AI summaries of the candidates (LAB-3740). `refresh` looks at neither the flag nor the member
 * list: its callers do. `sweep` picks only members of the list.
 */
@Injectable()
export class CandidateAiSummariesService {
  private readonly logger = new Logger(CandidateAiSummariesService.name);

  constructor(private readonly prisma: PrismaService, private readonly aiProvider: AiProviderService) {}

  /**
   * Brings one member's summary up to date. At most one pod works on a member at a time. When the CV or bio changed
   * during the model call, it runs once more; a change during that second call is left to the sweep.
   */
  async refresh(memberUid: string): Promise<RefreshOutcome> {
    const first = await this.refreshOnce(memberUid);
    if (first !== 'generated' && first !== 'failed') return first;
    const second = await this.refreshOnce(memberUid);
    return second === 'generated' || second === 'failed' || second === 'dropped' || second === 'no-source'
      ? second
      : first;
  }

  private async refreshOnce(memberUid: string): Promise<RefreshOutcome> {
    const member = await this.prisma.member.findFirst({
      where: { uid: memberUid, ...eligibleAspirantWhere() },
      select: refreshSelect,
    });
    if (!member) return 'not-a-candidate';
    const row: SummaryRow | null = member.aiSummary;
    const now = new Date();

    const { input } = buildSummaryInput(member, now);
    if (!input) {
      // The text it was made from is gone, so the summary goes too.
      if (row) await this.prisma.memberAiSummary.deleteMany({ where: { memberUid } });
      return 'no-source';
    }
    const state = summaryState(row, input, now);
    if (state !== 'due') return state;
    if (!hasCallLeft(member.aiSummaryCalls, now)) return 'over-limit';

    const failures = failuresFor(row, input);
    const claimToken = await this.claim(memberUid, row, input, failures, now);
    if (!claimToken) return 'running';

    const result = await this.generate(memberUid, input, failures.attempts + 1);
    if (!result) {
      // The last free call went to another run after the check above. This run did nothing, so it does not count.
      await this.prisma.memberAiSummary.updateMany({
        where: { memberUid, claimToken },
        data: { claimToken: null, claimedUntil: null, attempts: failures.attempts },
      });
      return 'over-limit';
    }
    return this.store(memberUid, claimToken, result, failures, row && isShown(row, input) ? { row, input } : null);
  }

  /**
   * Takes the member for this run, or returns null when another run did. The attempt counts from here on, so a run
   * that never ends counts too.
   */
  private async claim(
    memberUid: string,
    row: SummaryRow | null,
    input: SummaryInput,
    failures: SummaryFailures,
    now: Date
  ): Promise<string | null> {
    const claimToken = randomUUID();
    const claim = {
      claimToken,
      claimedUntil: new Date(now.getTime() + SUMMARY_CLAIM_MS),
      attempts: failures.attempts + 1,
      providerFailures: failures.providerFailures,
      nextAttemptAt: null,
    };
    const fresh = {
      source: input.source,
      status: MemberAiSummaryStatus.RUNNING,
      inputHash: input.inputHash,
      promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
      brief: null,
      points: [],
      errorCode: null,
    };
    if (!row) {
      try {
        await this.prisma.memberAiSummary.create({ data: { memberUid, ...fresh, ...claim } });
        return claimToken;
      } catch (error) {
        // P2002: another run created the row first. P2003: the member was deleted.
        const code = (error as { code?: string } | null)?.code;
        if (code === 'P2002' || code === 'P2003') return null;
        throw error;
      }
    }
    const { count } = await this.prisma.memberAiSummary.updateMany({
      // The row as it was read. Any other run changes at least one of these.
      where: {
        memberUid,
        status: row.status,
        inputHash: row.inputHash,
        promptVersion: row.promptVersion,
        attempts: row.attempts,
        providerFailures: row.providerFailures,
        claimToken: row.claimToken,
      },
      // A summary that is shown stays as it is while a newer prompt writes the next one.
      data: isShown(row, input) ? claim : { ...fresh, ...claim },
    });
    return count === 1 ? claimToken : null;
  }

  /**
   * One question, and a second one when the checks rejected the first answer. One question of a run is asked again
   * after a few seconds when the provider was busy. Null when no call is left.
   */
  private async generate(
    memberUid: string,
    input: SummaryInput,
    attempt: number
  ): Promise<GenerateSummaryResult | null> {
    let hasRetried = false;
    const ask = async (question: 1 | 2): Promise<GenerateSummaryResult | null> => {
      if (!(await this.takeCall(memberUid))) return null;
      const result = await this.callModel(memberUid, input, attempt, question);
      if (result.ok || !result.isRetryable || hasRetried) return result;
      hasRetried = true;
      await new Promise((resolve) => setTimeout(resolve, SUMMARY_QUICK_RETRY_MS));
      return (await this.takeCall(memberUid)) ? this.callModel(memberUid, input, attempt, question) : result;
    };

    const first = await ask(1);
    if (!first) return null;
    if (first.ok || [...PROVIDER_ERRORS, 'EMPTY_SUMMARY'].includes(first.errorCode)) return first;
    const second = await ask(2);
    if (!second) return first;
    // An answer was rejected, so the run counts as that also when the provider fails after it.
    const outcome = !second.ok && PROVIDER_ERRORS.includes(second.errorCode) ? first : second;
    return {
      ...outcome,
      inputTokens: addTokens(first.inputTokens, second.inputTokens),
      outputTokens: addTokens(first.outputTokens, second.outputTokens),
    };
  }

  /**
   * One model call and its log line. `attempt` is the run as the row counts it (a run in which only the provider failed
   * is counted again), `ask` is 2 for the second question of a run. A quick retry has the `ask` of the call before it.
   * The row keeps only the last run, so this line is the record of every answer; `input` is the start of its hash. A
   * rejected answer has all its codes and lengths. No text of the candidate or the model.
   */
  private async callModel(
    memberUid: string,
    input: SummaryInput,
    attempt: number,
    ask: 1 | 2
  ): Promise<GenerateSummaryResult> {
    const start = Date.now();
    const result = await generateCandidateSummary(this.aiProvider, input);
    const line = {
      memberUid,
      input: input.inputHash.slice(0, 12),
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      ms: Date.now() - start,
      outcome: result.ok ? 'READY' : result.errorCode,
      ...(!result.ok && result.rejected && rejectionNumbers(result.rejected)),
      attempt,
      ask,
    };
    logInfo(this.logger, `candidate summary call: ${JSON.stringify(line)}`);
    return result;
  }

  /**
   * Writes one model call down before it is made, or returns false when the member had all of them. Each of the slots
   * is used at most once in 24 hours, and only one run can take a slot, so the limit holds with several pods too. The
   * slots are not in the summary row: a new CV deletes that one.
   */
  private async takeCall(memberUid: string): Promise<boolean> {
    const calls = await this.prisma.memberAiSummaryCall.findMany({
      where: { memberUid },
      select: { slot: true, calledAt: true },
    });
    const now = new Date();
    for (let slot = 0; slot < SUMMARY_CALLS_PER_DAY; slot += 1) {
      const last = calls.find((call) => call.slot === slot);
      if (!last) {
        try {
          await this.prisma.memberAiSummaryCall.create({ data: { memberUid, slot, calledAt: now } });
          return true;
        } catch (error) {
          const code = (error as { code?: string } | null)?.code;
          // P2003: the member was deleted. P2002: another run took this slot.
          if (code === 'P2003') return false;
          if (code !== 'P2002') throw error;
        }
      } else if (!isRecentCall(last, now)) {
        const { count } = await this.prisma.memberAiSummaryCall.updateMany({
          where: { memberUid, slot, calledAt: last.calledAt },
          data: { calledAt: now },
        });
        if (count === 1) return true;
      }
    }
    return false;
  }

  /**
   * Writes the result only while the claim is still ours. A deleted row stays deleted. `shown` is the summary of an older
   * prompt that candidates still see.
   */
  private async store(
    memberUid: string,
    claimToken: string,
    result: GenerateSummaryResult,
    before: SummaryFailures,
    shown: { row: SummaryRow; input: SummaryInput } | null
  ): Promise<RefreshOutcome> {
    const now = new Date();
    const released = {
      claimToken: null,
      claimedUntil: null,
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    };
    let data: Prisma.MemberAiSummaryUpdateManyMutationInput;
    if (result.ok) {
      data = {
        ...released,
        status: MemberAiSummaryStatus.READY,
        promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
        brief: result.summary.brief,
        points: result.summary.points,
        generatedAt: now,
        attempts: 0,
        providerFailures: 0,
        nextAttemptAt: null,
        errorCode: null,
      };
    } else {
      // When the provider fails, the text is not to blame: the run is no attempt, and the retries do not end.
      const isProviderError = PROVIDER_ERRORS.includes(result.errorCode);
      const failures: SummaryFailures = isProviderError
        ? { attempts: before.attempts, providerFailures: before.providerFailures + 1 }
        : { attempts: before.attempts + 1, providerFailures: 0 };
      // The model found no work in the text: asking again would not change that.
      const isLast = result.errorCode === 'EMPTY_SUMMARY' || failures.attempts >= SUMMARY_MAX_ATTEMPTS;
      const failedRuns = isProviderError ? failures.providerFailures : failures.attempts;
      const delay = SUMMARY_RETRY_DELAYS_MS[Math.min(failedRuns, SUMMARY_RETRY_DELAYS_MS.length) - 1];
      const failure = {
        ...failures,
        claimToken: null,
        claimedUntil: null,
        errorCode: result.errorCode,
        nextAttemptAt: isLast ? null : new Date(now.getTime() + delay),
      };
      if (!shown) {
        data = {
          ...released,
          ...failure,
          status: MemberAiSummaryStatus.FAILED,
          attempts: isLast ? SUMMARY_MAX_ATTEMPTS : failures.attempts,
        };
      } else if (!isLast) {
        data = failure;
      } else if (
        checkSummary({ brief: shown.row.brief, points: shown.row.points }, shown.input).violations.length === 0
      ) {
        // The summary of the old prompt passes the checks of this one, so after the last attempt it counts as good for it.
        data = { ...failure, attempts: 0, promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION };
      } else {
        data = {
          ...released,
          ...failure,
          status: MemberAiSummaryStatus.FAILED,
          promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
          attempts: SUMMARY_MAX_ATTEMPTS,
          brief: null,
          points: [],
        };
      }
      this.logger.warn(`candidate summary of ${memberUid} failed: ${result.errorCode}, run ${failedRuns}`);
    }
    const { count } = await this.prisma.memberAiSummary.updateMany({ where: { memberUid, claimToken }, data });
    if (count === 0) return 'dropped';
    return result.ok ? 'generated' : 'failed';
  }

  /**
   * What the triggers miss: admin edits, enrichment, new Job Aspirants, a retry that is due, and work that a restart
   * cut off. The member list is part of the query, so members who are not on it take no place. It also deletes the rows
   * of members who are no longer in the pool for good, on the list or not.
   */
  async sweep(): Promise<{ due: number; outcomes: Partial<Record<RefreshOutcome, number>> }> {
    await this.prisma.memberAiSummary.deleteMany({ where: { member: leftThePoolWhere() } });
    const scope = candidateSummaryScope();
    const members: SweepRow[] = await this.prisma.member.findMany({
      where: { ...eligibleAspirantWhere(), ...(scope === 'all' ? {} : { uid: { in: scope } }) },
      select: refreshSelect,
    });
    const due: string[] = [];
    for (const [index, member] of members.entries()) {
      await letOthersRun(index);
      try {
        if (this.isDue(member)) due.push(member.uid);
      } catch (error) {
        // One broken row must not stop the others.
        this.logger.error(`candidate summary of ${member.uid} cannot be checked: ${errorName(error)}`);
      }
    }

    const queue = due.slice(0, SUMMARY_SWEEP_LIMIT);
    const outcomes: Partial<Record<RefreshOutcome, number>> = {};
    const worker = async () => {
      for (let uid = queue.shift(); uid; uid = queue.shift()) {
        try {
          const outcome = await this.refresh(uid);
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        } catch (error) {
          this.logger.error(`candidate summary of ${uid} stopped: ${errorName(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: SUMMARY_SWEEP_CONCURRENCY }, worker));
    return { due: due.length, outcomes };
  }

  private isDue(member: SweepRow): boolean {
    const now = new Date();
    const { input } = buildSummaryInput(member, now);
    // A row with no source left is due for its deletion.
    if (!input) return !!member.aiSummary;
    // A member with no call left must not take one of the places of this sweep.
    return summaryState(member.aiSummary, input, now) === 'due' && hasCallLeft(member.aiSummaryCalls, now);
  }
}

/** Why an answer was rejected, in codes, causes and lengths only: `match` and the texts are model output (LAB-3806). */
function rejectionNumbers({ output, violations }: RejectedSummary) {
  const timeMisses = violations.flatMap(({ time }) => time ?? []);
  return {
    codes: [...new Set(violations.map(({ code }) => code))],
    ...(timeMisses.length > 0 && { timeMisses }),
    ...(output && { briefLength: output.brief.length, pointLengths: output.points.map((point) => point.length) }),
  };
}

function addTokens(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

/** A database error can quote the row, so only its name and code are logged. */
export function errorName(error: unknown): string {
  const { name, code } = (error ?? {}) as { name?: string; code?: string };
  return [name ?? 'unknown error', code].filter(Boolean).join(' ');
}
