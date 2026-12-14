jest.mock('./team-activity-scorecard.service', () => ({ TeamActivityScorecardService: class {} }));

import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { TEAM_ACTIVITY_SCORECARD_DEFAULT_CRON, TeamActivityScorecardJob } from './team-activity-scorecard.job';

describe('TeamActivityScorecardJob', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
  });

  it('does nothing when the job flag is off', async () => {
    process.env = { ...env, TEAM_ACTIVITY_SCORECARD_JOB_ENABLED: '' };
    const scorecard = { run: jest.fn() };
    await new TeamActivityScorecardJob(scorecard as any).run();
    expect(scorecard.run).not.toHaveBeenCalled();
  });

  it('runs when the flag is on and swallows errors', async () => {
    process.env = { ...env, TEAM_ACTIVITY_SCORECARD_JOB_ENABLED: 'true' };
    const scorecard = { run: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new TeamActivityScorecardJob(scorecard as any).run()).resolves.toBeUndefined();
    expect(scorecard.run).toHaveBeenCalledTimes(1);
  });

  it('runs monthly at 06:00 UTC on the 1st by default', () => {
    const options = Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, TeamActivityScorecardJob.prototype.run);
    expect(TEAM_ACTIVITY_SCORECARD_DEFAULT_CRON).toBe('0 6 1 * *');
    expect(options).toMatchObject({ timeZone: 'UTC' });
    if (!process.env.TEAM_ACTIVITY_SCORECARD_CRON) {
      expect(options.cronTime).toBe('0 6 1 * *');
    }
  });
});
