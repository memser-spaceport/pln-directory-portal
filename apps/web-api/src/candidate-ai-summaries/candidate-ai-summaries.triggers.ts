import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import {
  areCandidateAiSummariesEnabled,
  candidateSummaryScope,
  isInCandidateSummaryScope,
  SUMMARY_DEBOUNCE_MS,
  SUMMARY_SWEEP_CRON,
} from './candidate-ai-summaries.constants';
import {
  CANDIDATE_SUMMARY_SOURCE_CHANGED,
  CandidateSummarySourceChangedPayload,
} from './candidate-ai-summaries.events';
import { CandidateAiSummariesService, errorName } from './candidate-ai-summaries.service';
import { logInfo } from './summary-log';

/**
 * Starts the summaries (LAB-3740), all of it behind `CANDIDATE_AI_SUMMARIES_ENABLED` and the member list. There is no
 * Bull queue: feature envs share the dev Redis but not the database, so another env could take the job. What a restart
 * loses, the sweep finds.
 */
@Injectable()
export class CandidateAiSummariesTriggers implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CandidateAiSummariesTriggers.name);
  private readonly waiting = new Map<string, NodeJS.Timeout>();
  private sweeping = false;

  constructor(private readonly summaries: CandidateAiSummariesService) {}

  /** The setting this process runs with. No uids: only how many. */
  onApplicationBootstrap(): void {
    const scope = candidateSummaryScope();
    const members = scope === 'all' ? 'all' : `${scope.length} members`;
    logInfo(this.logger, `candidate AI summaries: ${areCandidateAiSummariesEnabled() ? `on, ${members}` : 'off'}`);
  }

  /** Runs inside the save that emitted the event, so it only sets a timer and cannot fail. */
  @OnEvent(CANDIDATE_SUMMARY_SOURCE_CHANGED)
  onSourceChanged({ memberUid, immediate }: CandidateSummarySourceChangedPayload): void {
    if (!memberUid || !isInCandidateSummaryScope(memberUid)) return;
    const earlier = this.waiting.get(memberUid);
    if (earlier) clearTimeout(earlier);
    const timer = setTimeout(
      () => {
        this.waiting.delete(memberUid);
        this.summaries.refresh(memberUid).catch((error) => {
          this.logger.error(`candidate summary of ${memberUid} stopped: ${errorName(error)}`);
        });
      },
      immediate ? 0 : SUMMARY_DEBOUNCE_MS
    );
    timer.unref?.();
    this.waiting.set(memberUid, timer);
  }

  @Cron(SUMMARY_SWEEP_CRON, { name: 'candidate-ai-summaries-sweep', timeZone: 'UTC' })
  async sweep(): Promise<void> {
    if (!areCandidateAiSummariesEnabled() || this.sweeping) return;
    this.sweeping = true;
    try {
      const { due, outcomes } = await this.summaries.sweep();
      if (due > 0) logInfo(this.logger, `candidate summaries sweep: ${due} due, ${JSON.stringify(outcomes)}`);
    } catch (error) {
      this.logger.error(`candidate summaries sweep failed: ${errorName(error)}`);
    } finally {
      this.sweeping = false;
    }
  }

  onModuleDestroy(): void {
    this.waiting.forEach((timer) => clearTimeout(timer));
    this.waiting.clear();
  }
}
