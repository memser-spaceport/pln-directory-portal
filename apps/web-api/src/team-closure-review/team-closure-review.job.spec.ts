import { TeamClosureReviewJob } from './team-closure-review.job';

describe('TeamClosureReviewJob', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
  });

  it('does nothing when the job flag is off', async () => {
    process.env = { ...env, TEAM_CLOSURE_REVIEW_JOB_ENABLED: '' };
    const review = { runReview: jest.fn() };
    await new TeamClosureReviewJob(review as any).run();
    expect(review.runReview).not.toHaveBeenCalled();
  });

  it('runs a review when the flag is on and swallows errors', async () => {
    process.env = { ...env, TEAM_CLOSURE_REVIEW_JOB_ENABLED: 'true' };
    const review = { runReview: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(new TeamClosureReviewJob(review as any).run()).resolves.toBeUndefined();
    expect(review.runReview).toHaveBeenCalledTimes(1);
  });
});
