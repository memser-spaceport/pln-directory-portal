import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Member } from '@prisma/client';
import { candidateSummarySourceChanged } from '../candidate-ai-summaries/candidate-ai-summaries.events';
import { AnalyticsService } from '../analytics/service/analytics.service';
import { CacheService } from '../utils/cache/cache.service';
import { HuskyRevalidationService } from '../husky/husky-revalidation.service';
import { ForestAdminService } from '../utils/forest-admin/forest-admin.service';
import { ANALYTICS_EVENTS, UPDATE, CREATE } from '../utils/constants';
import { LogService } from '../shared/log.service';

/** A follow-up step that still runs after this time is logged: Redis can wait without end instead of failing. */
const SLOW_STEP_MS = 10_000;

@Injectable()
export class MembersHooksService {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly cacheService: CacheService,
    private readonly huskyRevalidationService: HuskyRevalidationService,
    private readonly forestadminService: ForestAdminService,
    private readonly eventEmitter: EventEmitter2,
    private readonly logger: LogService
  ) {}

  /**
   * Executes post-create actions: cache reset, husky revalidation, Airtable sync and the analytics event.
   * The steps are independent: a failed or slow one is logged and does not stop the others. Never rejects.
   */
  async postCreateActions(member: Member, requestorEmail: string): Promise<void> {
    await Promise.all([
      this.runStep('cache reset', member.uid, () => this.cacheService.reset({ service: 'members' })),
      this.runStep('husky revalidation', member.uid, () =>
        this.huskyRevalidationService.triggerHuskyRevalidation('members', member.uid, CREATE)
      ),
      this.runStep('Airtable sync', member.uid, () => this.forestadminService.triggerAirtableSync()),
      this.runStep('analytics event', member.uid, () =>
        this.analyticsService.trackEvent({
          name: ANALYTICS_EVENTS.MEMBER.MEMBER_CREATE,
          distinctId: requestorEmail,
          properties: {
            uid: member.uid,
            name: member.name,
            email: member.email,
            timestamp: new Date().toISOString(),
          },
        })
      ),
    ]);
  }

  /** The log line has the error's name and code only: its message can hold member data. */
  private async runStep(step: string, memberUid: string, run: () => Promise<unknown>): Promise<void> {
    const slowTimer = setTimeout(
      () => this.logger.error(`Member create follow-up is slow: step=${step} memberUid=${memberUid}`),
      SLOW_STEP_MS
    );
    try {
      await run();
    } catch (error) {
      const { name, code } = (error ?? {}) as { name?: string; code?: string };
      this.logger.error(
        `Member create follow-up failed: step=${step} memberUid=${memberUid} error=${name} code=${code ?? '-'}`
      );
    } finally {
      clearTimeout(slowTimer);
    }
  }

  /**
   * Executes post-update actions such as resetting the cache and triggering Airtable sync.
   * Also tracks the member updation event with analytics.
   * This ensures that the system is up-to-date with the latest changes.
   */
  async postUpdateActions(
    member: Member,
    requestorEmail: string
  ): Promise<void> {
    // First, so that a failure of the services below cannot skip it (LAB-3740).
    candidateSummarySourceChanged(this.eventEmitter, { memberUid: member.uid });

    // Reset cache for members
    await this.cacheService.reset({ service: 'members' });

    // Trigger husky revalidation for members
    this.huskyRevalidationService.triggerHuskyRevalidation('members', member.uid, UPDATE);

    // Trigger Airtable sync
    await this.forestadminService.triggerAirtableSync();

    // Track member update event with analytics
    await this.analyticsService.trackEvent({
      name: ANALYTICS_EVENTS.MEMBER.MEMBER_UPDATE,
      distinctId: requestorEmail,
      properties: {
        uid: member.uid,
        name: member.name,
        email: member.email,
        timestamp: new Date().toISOString()
      }
    });
  }
}
