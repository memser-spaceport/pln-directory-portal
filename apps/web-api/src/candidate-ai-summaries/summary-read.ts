import { MemberAiSummarySource, MemberAiSummaryStatus, Prisma } from '@prisma/client';
import { CandidateAiSummary } from 'libs/contracts/src/schema/candidate-pool';
import { SUMMARY_SLICE } from './candidate-ai-summaries.constants';
import { buildSummaryInput, SummaryMember } from './summary-input';

/** Building the input takes CPU time. Await this in a loop over members, so that other requests run in between. */
export async function letOthersRun(index: number): Promise<void> {
  if (index % SUMMARY_SLICE === SUMMARY_SLICE - 1) await new Promise((resolve) => setImmediate(resolve));
}

export const shownSummarySelect = Prisma.validator<Prisma.MemberAiSummarySelect>()({
  source: true,
  status: true,
  inputHash: true,
  brief: true,
  points: true,
});

export type ShownSummaryRow = {
  source: MemberAiSummarySource;
  status: MemberAiSummaryStatus;
  inputHash: string;
  brief: string | null;
  points: string[];
};

/**
 * The summary as the Candidates list returns it, or null (LAB-3740). It is returned only while the hash of the member's
 * present CV or bio is the one it was made from, so a summary cannot outlive its source when a write path is missed.
 */
export function shownSummary(member: SummaryMember, row: ShownSummaryRow | null, now: Date): CandidateAiSummary | null {
  if (!row || row.status !== MemberAiSummaryStatus.READY || !row.brief) return null;
  const { input } = buildSummaryInput(member, now);
  if (!input || input.inputHash !== row.inputHash) return null;
  const isCv = row.source === MemberAiSummarySource.CV;
  return { source: isCv ? 'cv' : 'profile', brief: row.brief, points: isCv ? row.points : [] };
}
