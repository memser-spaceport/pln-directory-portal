import { Injectable, Logger } from '@nestjs/common';
import { MemberAiSummaryStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { eligibleAspirantWhere, leftThePoolWhere } from '../candidate-pool/candidate-pool.logic';
import { AiProviderService } from '../shared/ai-provider.service';
import { PrismaService } from '../shared/prisma.service';
import {
  CANDIDATE_SUMMARY_PROMPT_VERSION,
  SUMMARY_CLAIM_MS,
  SUMMARY_MAX_ATTEMPTS,
  SUMMARY_RETRY_DELAYS_MS,
  SUMMARY_SWEEP_CONCURRENCY,
  SUMMARY_SWEEP_LIMIT,
} from './candidate-ai-summaries.constants';
import { generateCandidateSummary, GenerateSummaryResult } from './summary-generate';
import { buildSummaryInput, SummaryInput, SummaryMember, summaryMemberSelect } from './summary-input';
import { attemptsFor, isShown, SummaryRow, summaryRowSelect, summaryState } from './summary-state';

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
  | 'given-up';

type SweepRow = SummaryMember & { aiSummary: SummaryRow | null };

/** Members looked at before the sweep lets other requests run. */
const SWEEP_SLICE = 25;

/** Makes and stores the AI summaries of the candidates (LAB-3740). It does not look at the flag: its callers do. */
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
      select: { ...summaryMemberSelect, aiSummary: { select: summaryRowSelect } },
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

    const attempts = attemptsFor(row, input) + 1;
    const claimToken = await this.claim(memberUid, row, input, attempts, now);
    if (!claimToken) return 'running';

    const result = await this.generate(input);
    return this.store(memberUid, claimToken, result, attempts, !!row && isShown(row, input));
  }

  /** Takes the member for this run, or returns null when another run did. The attempt counts from here on. */
  private async claim(
    memberUid: string,
    row: SummaryRow | null,
    input: SummaryInput,
    attempts: number,
    now: Date
  ): Promise<string | null> {
    const claimToken = randomUUID();
    const claim = {
      claimToken,
      claimedUntil: new Date(now.getTime() + SUMMARY_CLAIM_MS),
      attempts,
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
        claimToken: row.claimToken,
      },
      // A summary that is shown stays as it is while a newer prompt writes the next one.
      data: isShown(row, input) ? claim : { ...fresh, ...claim },
    });
    return count === 1 ? claimToken : null;
  }

  /** One call, and a second one when the checks rejected the first answer. */
  private async generate(input: SummaryInput): Promise<GenerateSummaryResult> {
    const first = await generateCandidateSummary(this.aiProvider, input);
    if (first.ok || ['MODEL_ERROR', 'MODEL_TIMEOUT', 'EMPTY_SUMMARY'].includes(first.errorCode)) return first;
    const second = await generateCandidateSummary(this.aiProvider, input);
    return {
      ...second,
      inputTokens: addTokens(first.inputTokens, second.inputTokens),
      outputTokens: addTokens(first.outputTokens, second.outputTokens),
    };
  }

  /** Writes the result only while the claim is still ours. A deleted row stays deleted. */
  private async store(
    memberUid: string,
    claimToken: string,
    result: GenerateSummaryResult,
    attempts: number,
    keepShown: boolean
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
        nextAttemptAt: null,
        errorCode: null,
      };
    } else {
      // The model found no work in the text: asking again would not change that.
      const isLast = result.errorCode === 'EMPTY_SUMMARY' || attempts >= SUMMARY_MAX_ATTEMPTS;
      const nextAttemptAt = isLast ? null : new Date(now.getTime() + SUMMARY_RETRY_DELAYS_MS[attempts - 1]);
      const failure = { claimToken: null, claimedUntil: null, errorCode: result.errorCode, nextAttemptAt };
      if (!keepShown) {
        data = {
          ...released,
          ...failure,
          status: MemberAiSummaryStatus.FAILED,
          attempts: isLast ? SUMMARY_MAX_ATTEMPTS : attempts,
        };
      } else {
        // The summary of the old prompt is still true. After the last attempt it counts as good for this prompt too.
        data = isLast ? { ...failure, attempts: 0, promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION } : failure;
      }
      this.logger.warn(`candidate summary of ${memberUid} failed: ${result.errorCode}, attempt ${attempts}`);
    }
    const { count } = await this.prisma.memberAiSummary.updateMany({ where: { memberUid, claimToken }, data });
    if (count === 0) return 'dropped';
    return result.ok ? 'generated' : 'failed';
  }

  /**
   * What the triggers miss: admin edits, enrichment, new Job Aspirants, a retry that is due, and work that a restart
   * cut off. It also deletes the rows of members who are no longer in the pool for good.
   */
  async sweep(): Promise<{ due: number; outcomes: Partial<Record<RefreshOutcome, number>> }> {
    await this.prisma.memberAiSummary.deleteMany({ where: { member: leftThePoolWhere() } });
    const members: SweepRow[] = await this.prisma.member.findMany({
      where: eligibleAspirantWhere(),
      select: { ...summaryMemberSelect, aiSummary: { select: summaryRowSelect } },
    });
    const due: string[] = [];
    for (const [index, member] of members.entries()) {
      if (index % SWEEP_SLICE === SWEEP_SLICE - 1) await new Promise((resolve) => setImmediate(resolve));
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
    return input ? summaryState(member.aiSummary, input, now) === 'due' : !!member.aiSummary;
  }
}

function addTokens(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

/** A database error can quote the row, so only its name and code are logged. */
export function errorName(error: unknown): string {
  const { name, code } = (error ?? {}) as { name?: string; code?: string };
  return [name ?? 'unknown error', code].filter(Boolean).join(' ');
}
