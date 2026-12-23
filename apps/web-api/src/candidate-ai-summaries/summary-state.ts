import { MemberAiSummarySource, MemberAiSummaryStatus, Prisma } from '@prisma/client';
import {
  CANDIDATE_SUMMARY_PROMPT_VERSION,
  SUMMARY_CALLS_PER_DAY,
  SUMMARY_CALLS_WINDOW_MS,
  SUMMARY_MAX_ATTEMPTS,
} from './candidate-ai-summaries.constants';
import { SummaryInput } from './summary-input';

export const summaryRowSelect = Prisma.validator<Prisma.MemberAiSummarySelect>()({
  source: true,
  status: true,
  inputHash: true,
  promptVersion: true,
  brief: true,
  points: true,
  attempts: true,
  providerFailures: true,
  nextAttemptAt: true,
  claimToken: true,
  claimedUntil: true,
});

export type SummaryRow = {
  source: MemberAiSummarySource;
  status: MemberAiSummaryStatus;
  inputHash: string;
  promptVersion: number;
  brief: string | null;
  points: string[];
  /** Runs that ended with a rejected answer, or did not end. */
  attempts: number;
  /** Runs in a row in which the provider failed. They do not count as attempts. */
  providerFailures: number;
  nextAttemptAt: Date | null;
  claimToken: string | null;
  claimedUntil: Date | null;
};

/** `due`: a run may start now. The others need no run, or not yet. */
export type SummaryState = 'due' | 'up-to-date' | 'running' | 'waiting' | 'given-up';

/** Whether a summary of the present input is shown already. A newer prompt refreshes it in the background. */
export function isShown(row: SummaryRow, input: SummaryInput): boolean {
  return row.status === MemberAiSummaryStatus.READY && row.inputHash === input.inputHash;
}

export type SummaryFailures = Pick<SummaryRow, 'attempts' | 'providerFailures'>;

/** Failed runs that count against this input. An edit starts from 0, and so does a new prompt after a failure. */
export function failuresFor(row: SummaryRow | null, input: SummaryInput): SummaryFailures {
  const counts =
    row?.inputHash === input.inputHash &&
    (isShown(row, input) || row.promptVersion === CANDIDATE_SUMMARY_PROMPT_VERSION);
  return row && counts
    ? { attempts: row.attempts, providerFailures: row.providerFailures }
    : { attempts: 0, providerFailures: 0 };
}

export type SummaryCall = { calledAt: Date };

/** Whether a call at `calledAt` still counts against the daily limit. */
export function isRecentCall({ calledAt }: SummaryCall, now: Date): boolean {
  return now.getTime() - calledAt.getTime() < SUMMARY_CALLS_WINDOW_MS;
}

export function hasCallLeft(calls: SummaryCall[], now: Date): boolean {
  return calls.filter((call) => isRecentCall(call, now)).length < SUMMARY_CALLS_PER_DAY;
}

export function summaryState(row: SummaryRow | null, input: SummaryInput, now: Date): SummaryState {
  if (!row) return 'due';
  if (isShown(row, input) && row.promptVersion === CANDIDATE_SUMMARY_PROMPT_VERSION) return 'up-to-date';
  if (row.claimedUntil && row.claimedUntil > now) return 'running';
  const { attempts, providerFailures } = failuresFor(row, input);
  if (attempts === 0 && providerFailures === 0) return 'due';
  if (attempts >= SUMMARY_MAX_ATTEMPTS) return 'given-up';
  return row.nextAttemptAt && row.nextAttemptAt > now ? 'waiting' : 'due';
}
