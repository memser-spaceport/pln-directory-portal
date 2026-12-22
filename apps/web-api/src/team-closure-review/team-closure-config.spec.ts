import {
  activityAiMaxPerRun,
  activityDismissCooldownDays,
  activityRescoreDays,
  activityThresholds,
  deadSiteMinScore,
  isActivityScorecardJobEnabled,
  isDeadSiteAutoConfirmEnabled,
  isAutoConfirmEnabled,
} from './team-closure-config';

describe('team-closure-config', () => {
  it('keeps both auto flags off by default', () => {
    expect(isAutoConfirmEnabled({})).toBe(false);
    expect(isActivityScorecardJobEnabled({})).toBe(false);
    expect(isAutoConfirmEnabled({ TEAM_CLOSURE_AUTO_CONFIRM_ENABLED: 'yes' })).toBe(false);
  });

  it('turns the flags on only for "true"', () => {
    expect(isAutoConfirmEnabled({ TEAM_CLOSURE_AUTO_CONFIRM_ENABLED: ' TRUE ' })).toBe(true);
    expect(isActivityScorecardJobEnabled({ TEAM_ACTIVITY_SCORECARD_JOB_ENABLED: 'true' })).toBe(true);
  });

  it('uses the defaults', () => {
    expect(activityThresholds({})).toEqual({ autoConfirm: 95, review: 50 });
    expect(activityAiMaxPerRun({})).toBe(500);
    expect(activityRescoreDays({})).toBe(30);
    expect(activityDismissCooldownDays({})).toBe(90);
  });

  it('applies valid overrides', () => {
    expect(
      activityThresholds({ TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD: '90', TEAM_ACTIVITY_REVIEW_THRESHOLD: '60' })
    ).toEqual({ autoConfirm: 90, review: 60 });
    expect(activityAiMaxPerRun({ TEAM_ACTIVITY_AI_MAX_PER_RUN: '0' })).toBe(0);
    expect(activityRescoreDays({ TEAM_ACTIVITY_RESCORE_DAYS: '14' })).toBe(14);
    expect(activityDismissCooldownDays({ TEAM_ACTIVITY_DISMISS_COOLDOWN_DAYS: '0' })).toBe(0);
  });

  it('falls back to the default on invalid values', () => {
    expect(activityThresholds({ TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD: '101' })).toEqual({
      autoConfirm: 95,
      review: 50,
    });
    expect(activityThresholds({ TEAM_ACTIVITY_REVIEW_THRESHOLD: 'abc' })).toEqual({ autoConfirm: 95, review: 50 });
    expect(activityAiMaxPerRun({ TEAM_ACTIVITY_AI_MAX_PER_RUN: '9999' })).toBe(500);
    expect(activityAiMaxPerRun({ TEAM_ACTIVITY_AI_MAX_PER_RUN: '2.5' })).toBe(500);
    expect(activityRescoreDays({ TEAM_ACTIVITY_RESCORE_DAYS: '-1' })).toBe(30);
  });

  it('rejects a review threshold above the auto threshold', () => {
    expect(
      activityThresholds({ TEAM_ACTIVITY_AUTO_CONFIRM_THRESHOLD: '60', TEAM_ACTIVITY_REVIEW_THRESHOLD: '80' })
    ).toEqual({ autoConfirm: 95, review: 50 });
  });

  it('keeps the dead-website rule off unless "true"', () => {
    expect(isDeadSiteAutoConfirmEnabled({})).toBe(false);
    expect(isDeadSiteAutoConfirmEnabled({ TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED: '1' })).toBe(false);
    expect(isDeadSiteAutoConfirmEnabled({ TEAM_CLOSURE_AUTO_CONFIRM_ENABLED: 'true' })).toBe(false);
    expect(isDeadSiteAutoConfirmEnabled({ TEAM_CLOSURE_DEAD_SITE_AUTO_CONFIRM_ENABLED: ' True ' })).toBe(true);
  });

  it('reads the dead-website minimum score with a default of 80', () => {
    expect(deadSiteMinScore({})).toBe(80);
    expect(deadSiteMinScore({ TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE: '70' })).toBe(70);
    expect(deadSiteMinScore({ TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE: '101' })).toBe(80);
    expect(deadSiteMinScore({ TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE: 'x' })).toBe(80);
    expect(deadSiteMinScore({ TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE: '40' })).toBe(80);
    expect(deadSiteMinScore({ TEAM_ACTIVITY_DEAD_SITE_MIN_SCORE: '60', TEAM_ACTIVITY_REVIEW_THRESHOLD: '70' })).toBe(
      80
    );
  });
});
