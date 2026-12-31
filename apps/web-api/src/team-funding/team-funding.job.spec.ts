jest.mock('./team-funding-enrichment.service', () => ({ TeamFundingEnrichmentService: class {} }));

import { TEAM_FUNDING_ENRICHMENT_DEFAULT_CRON } from './team-funding.constants';
import { TeamFundingJob } from './team-funding.job';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

describe('TeamFundingJob', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
  });

  it('does nothing when the job flag is off', async () => {
    process.env = { ...env, IS_TEAM_FUNDING_ENRICHMENT_ENABLED: '' };
    const enrichment = { run: jest.fn() };
    await new TeamFundingJob(enrichment as any).runCron();
    expect(enrichment.run).not.toHaveBeenCalled();
  });

  it('skips a second run while the lock is held', async () => {
    process.env = { ...env, IS_TEAM_FUNDING_ENRICHMENT_ENABLED: 'true' };
    let release: () => void = () => undefined;
    const enrichment = {
      run: jest.fn(
        () =>
          new Promise<{ processed: number; failed: number }>((resolve) => {
            release = () => resolve({ processed: 1, failed: 0 });
          })
      ),
    };
    const job = new TeamFundingJob(enrichment as any);
    const first = job.runLocked();
    const second = await job.runLocked();
    expect(second).toEqual({ started: false, processed: 0, failed: 0 });
    release();
    await first;
    expect(enrichment.run).toHaveBeenCalledTimes(1);
  });

  it('runs at 03:00 UTC on the 1st and 15th by default', () => {
    const options = Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, TeamFundingJob.prototype.runCron);
    expect(TEAM_FUNDING_ENRICHMENT_DEFAULT_CRON).toBe('0 3 1,15 * *');
    expect(options).toMatchObject({ timeZone: 'UTC' });
    if (!process.env.TEAM_FUNDING_ENRICHMENT_CRON) {
      expect(options.cronTime).toBe('0 3 1,15 * *');
    }
  });
});
