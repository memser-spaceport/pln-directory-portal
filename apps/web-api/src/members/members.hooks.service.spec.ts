// Their chains load ESM packages that this jest config cannot parse; the service gets them by hand here.
jest.mock('../analytics/service/analytics.service', () => ({ AnalyticsService: class AnalyticsService {} }));
jest.mock('../utils/cache/cache.service', () => ({ CacheService: class CacheService {} }));
jest.mock('../husky/husky-revalidation.service', () => ({
  HuskyRevalidationService: class HuskyRevalidationService {},
}));
jest.mock('../utils/forest-admin/forest-admin.service', () => ({ ForestAdminService: class ForestAdminService {} }));

import { EventEmitter2 } from '@nestjs/event-emitter';
import { CANDIDATE_SUMMARY_SOURCE_CHANGED } from '../candidate-ai-summaries/candidate-ai-summaries.events';
import { MembersHooksService } from './members.hooks.service';

describe('MembersHooksService.postUpdateActions', () => {
  it('asks for a new AI summary of the member, also when a later step fails (LAB-3740)', async () => {
    const emit = jest.fn();
    const service = Object.create(MembersHooksService.prototype);
    Object.assign(service, {
      eventEmitter: { emit },
      cacheService: { reset: jest.fn().mockRejectedValue(new Error('redis down')) },
    });
    await expect(service.postUpdateActions({ uid: 'm1' }, 'a@example.com')).rejects.toThrow('redis down');
    expect(emit.mock.calls).toEqual([['candidate-summary.source-changed', { memberUid: 'm1' }]]);
  });

  it('finishes the save steps when the listener throws', async () => {
    const eventEmitter = new EventEmitter2();
    const listener = jest.fn(() => {
      throw new Error('listener broke');
    });
    eventEmitter.on(CANDIDATE_SUMMARY_SOURCE_CHANGED, listener);
    const reset = jest.fn().mockResolvedValue(undefined);
    const trackEvent = jest.fn().mockResolvedValue(undefined);
    const service = Object.create(MembersHooksService.prototype);
    Object.assign(service, {
      eventEmitter,
      cacheService: { reset },
      huskyRevalidationService: { triggerHuskyRevalidation: jest.fn() },
      forestadminService: { triggerAirtableSync: jest.fn().mockResolvedValue(undefined) },
      analyticsService: { trackEvent },
    });
    await expect(service.postUpdateActions({ uid: 'm1' }, 'a@example.com')).resolves.toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledTimes(1);
  });
});
