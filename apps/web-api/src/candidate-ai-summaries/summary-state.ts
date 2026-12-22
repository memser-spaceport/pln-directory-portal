import { MemberAiSummarySource, MemberAiSummaryStatus, Prisma } from '@prisma/client';
import { CANDIDATE_SUMMARY_PROMPT_VERSION, SUMMARY_MAX_ATTEMPTS } from './candidate-ai-summaries.constants';
import { SummaryInput } from './summary-input';

export const summaryRowSelect = Prisma.validator<Prisma.MemberAiSummarySelect>()({
  source: true,
  status: true,
  inputHash: true,
  promptVersion: true,
  attempts: true,
  nextAttemptAt: true,
  claimToken: true,
  claimedUntil: true,
});

export type SummaryRow = {
  source: MemberAiSummarySource;
  status: MemberAiSummaryStatus;
  inputHash: string;
  promptVersion: number;
  attempts: number;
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

/** Failed runs that count against this input. An edit starts from 0, and so does a new prompt after a failure. */
export function attemptsFor(row: SummaryRow | null, input: SummaryInput): number {
  if (!row || row.inputHash !== input.inputHash) return 0;
  return isShown(row, input) || row.promptVersion === CANDIDATE_SUMMARY_PROMPT_VERSION ? row.attempts : 0;
}

export function summaryState(row: SummaryRow | null, input: SummaryInput, now: Date): SummaryState {
  if (!row) return 'due';
  if (isShown(row, input) && row.promptVersion === CANDIDATE_SUMMARY_PROMPT_VERSION) return 'up-to-date';
  if (row.claimedUntil && row.claimedUntil > now) return 'running';
  const attempts = attemptsFor(row, input);
  if (attempts === 0) return 'due';
  if (attempts >= SUMMARY_MAX_ATTEMPTS) return 'given-up';
  return row.nextAttemptAt && row.nextAttemptAt > now ? 'waiting' : 'due';
}
