jest.mock('./team-activity-scorecard.service', () => ({ TeamActivityScorecardService: class {} }));

import { TeamActivityScorecardJob } from './team-activity-scorecard.job';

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
});
