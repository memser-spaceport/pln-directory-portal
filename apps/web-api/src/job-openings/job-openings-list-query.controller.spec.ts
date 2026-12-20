// Same module-boundary stubs as job-openings-saved.routes.spec.ts: the controller
// pulls in services that reach ESM-only packages Jest will not parse.
jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));
jest.mock('./job-openings-query.service', () => ({ JobOpeningsQueryService: class {} }));
jest.mock('./job-openings-referral.service', () => ({ JobOpeningsReferralService: class {} }));
jest.mock('./job-openings-application.service', () => ({ JobOpeningsApplicationService: class {} }));
jest.mock('./job-openings-sign-up.service', () => ({ JobOpeningsSignUpService: class {} }));
jest.mock('./job-openings-interest.service', () => ({ JobOpeningsInterestService: class {} }));
jest.mock('./job-openings-saved.service', () => ({ JobOpeningsSavedService: class {} }));
jest.mock('./job-openings-for-you.service', () => ({ JobOpeningsForYouService: class {} }));

import { BadRequestException } from '@nestjs/common';
import { JobOpeningsController } from './job-openings.controller';
import type { JobOpeningsQueryService } from './job-openings-query.service';

/**
 * LAB-3514: bad query input on the list and the facets is a 400, not the 500
 * a raw ZodError gives through the global exception filter.
 */
describe('job openings list and filters query validation', () => {
  let query: { listJobOpenings: jest.Mock; getFilters: jest.Mock };
  let controller: JobOpeningsController;

  beforeEach(() => {
    query = {
      listJobOpenings: jest.fn().mockResolvedValue({ groups: [] }),
      getFilters: jest.fn().mockResolvedValue({}),
    };
    controller = new JobOpeningsController(
      query as unknown as JobOpeningsQueryService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
  });

  const call = (handler: 'getJobs' | 'getJobFilters', q: Record<string, unknown>) =>
    controller[handler]({ query: q, userEmail: 'me@example.com' } as never);

  describe.each(['getJobs', 'getJobFilters'] as const)('%s', (handler) => {
    it('answers 400 for windowDays=abc', async () => {
      await expect(call(handler, { windowDays: 'abc' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('answers 400 for a partial pay filter and names the missing parameters', async () => {
      const error = await call(handler, { payMin: '100000' }).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getStatus()).toBe(400);
      expect(error.message).toContain('payCurrency');
      expect(error.message).toContain('payPeriod');
      expect(error.message).not.toContain('payMin:');
    });

    it('answers 400 for an unknown team type', async () => {
      await expect(call(handler, { teamType: 'foo' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('passes cleared filters through as absent', async () => {
      const raw = { teamType: '', payMin: '', payCurrency: '', payPeriod: '' };
      await call(handler, raw);

      const service = handler === 'getJobs' ? query.listJobOpenings : query.getFilters;
      const [parsed] = service.mock.calls[0];
      for (const key of Object.keys(raw)) {
        expect(parsed[key]).toBeUndefined();
      }
    });

    it('answers 400 and names the cleared field in a partial pay filter', async () => {
      const error = await call(handler, { payMin: '180000', payCurrency: '', payPeriod: 'year' }).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getStatus()).toBe(400);
      expect(error.message).toMatch(/^payCurrency:/);
    });

    it('passes valid team type and pay parameters to the service with the session email', async () => {
      await call(handler, {
        teamType: 'network',
        payMin: '180000',
        payCurrency: 'USD',
        payPeriod: 'year',
        windowDays: '30',
      });

      const service = handler === 'getJobs' ? query.listJobOpenings : query.getFilters;
      expect(service).toHaveBeenCalledWith(
        expect.objectContaining({
          teamType: 'network',
          payMin: 180000,
          payCurrency: 'USD',
          payPeriod: 'year',
          windowDays: 30,
        }),
        'me@example.com'
      );
    });
  });
});
