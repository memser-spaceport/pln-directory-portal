import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

/** The CV, bio, name, handles or experience of a member changed and is saved (LAB-3740). */
export const CANDIDATE_SUMMARY_SOURCE_CHANGED = 'candidate-summary.source-changed';

export type CandidateSummarySourceChangedPayload = {
  memberUid: string;
  /** A CV parse or removal: no wait for more edits. */
  immediate?: boolean;
};

const logger = new Logger('CandidateSummarySourceChanged');

/**
 * Tells the summaries that a save is done. Call it after the commit. `emit` runs its listeners inside the call, so an
 * error of one is caught here: it must never fail the save. The listener of the summaries only sets a timer, so there is
 * nothing to await, and it does nothing for a member who is not in `candidateSummaryScope()`. The listener of the LabOS
 * agent (LAB-3783) deletes its kept replies about the member and never rejects.
 */
export function candidateSummarySourceChanged(
  eventEmitter: EventEmitter2,
  payload: CandidateSummarySourceChangedPayload
): void {
  try {
    eventEmitter.emit(CANDIDATE_SUMMARY_SOURCE_CHANGED, payload);
  } catch (error) {
    logger.error(`no summary check for ${payload.memberUid}: ${(error as Error | null)?.name ?? 'unknown error'}`);
  }
}
