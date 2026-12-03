import type { Logger } from '@nestjs/common';
import type { AnalyticsService } from '../analytics/service/analytics.service';
import { ANALYTICS_EVENTS } from '../utils/constants';

/** Where a member turned activation emails off or on (LAB-3506). */
export type ActivationEmailsChangeVia = 'link' | 'list-unsubscribe' | 'settings';

/**
 * `activation-emails-stopped` / `activation-emails-resumed` in PostHog, sent only when the value changed.
 * Fire-and-forget: a tracking failure, thrown or rejected, is logged and never reaches the route.
 */
export function trackActivationEmailsChanged(
  analytics: AnalyticsService,
  logger: Logger,
  args: { memberUid: string; enabled: boolean; via: ActivationEmailsChangeVia }
): void {
  const name = args.enabled ? ANALYTICS_EVENTS.ACTIVATION_EMAILS.RESUMED : ANALYTICS_EVENTS.ACTIVATION_EMAILS.STOPPED;
  const fail = (error: unknown) =>
    logger.error(`analytics event ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
  try {
    Promise.resolve(analytics.trackEvent({ name, distinctId: args.memberUid, properties: { via: args.via } })).catch(
      fail
    );
  } catch (error) {
    fail(error);
  }
}
