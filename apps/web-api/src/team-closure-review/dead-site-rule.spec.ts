import { DeadSiteInput, evaluateDeadSiteRule, hasAdminKeptAlive, isProtectedPriority } from './dead-site-rule';

const match: DeadSiteInput = {
  score: 85,
  consecutiveWebsiteFailures: 3,
  websiteOutcome: 'DNS_FAILURE',
  priority: 5,
  isFund: false,
  adminKeptAlive: false,
  aliveWithinWindow: false,
};
const settings = { minScore: 80 };

describe('evaluateDeadSiteRule', () => {
  it('closes a low-priority team with a dead website and no alive signal, with its signals', () => {
    expect(evaluateDeadSiteRule(match, settings)).toEqual({
      close: true,
      signals: {
        rule: 'dead_site',
        score: 85,
        consecutiveWebsiteFailures: 3,
        websiteOutcome: 'DNS_FAILURE',
        priority: 5,
        aliveWindowDays: 365,
      },
    });
  });

  it.each([4, 5, 99, null])('closes priority %s', (priority) => {
    expect(evaluateDeadSiteRule({ ...match, priority }, settings).close).toBe(true);
  });

  it.each<[string, Partial<DeadSiteInput>, string]>([
    ['score 79', { score: 79 }, 'score'],
    ['one failed website check', { consecutiveWebsiteFailures: 1 }, 'website'],
    ['a parked domain with no failure streak', { consecutiveWebsiteFailures: 0, websiteOutcome: 'PARKED' }, 'website'],
    ['priority 1', { priority: 1 }, 'priority'],
    ['priority 2', { priority: 2 }, 'priority'],
    ['priority 3', { priority: 3 }, 'priority'],
    ['a fund', { isFund: true }, 'fund'],
    ['a team an admin kept', { adminKeptAlive: true }, 'admin_kept_alive'],
    ['an alive signal in the window', { aliveWithinWindow: true }, 'alive_signal'],
    ['an unknown alive result', { aliveWithinWindow: undefined }, 'alive_lookup_failed'],
  ])('keeps %s for review', (_label, change, reason) => {
    expect(evaluateDeadSiteRule({ ...match, ...change }, settings)).toEqual({ close: false, reason });
  });

  it('uses the configured minimum score', () => {
    expect(evaluateDeadSiteRule({ ...match, score: 72 }, { minScore: 70 }).close).toBe(true);
  });
});

describe('isProtectedPriority', () => {
  it('protects priority 1–3 only', () => {
    expect([1, 2, 3, 4, 5, 99, null].map(isProtectedPriority)).toEqual([true, true, true, false, false, false, false]);
  });
});

describe('hasAdminKeptAlive', () => {
  const row = (state: string, reviewedByEmail: string | null, source = 'ACTIVITY_SCORECARD') =>
    ({ state, reviewedByEmail, source } as any);

  it('is true after an admin dismissal or a reactivation of a scorecard candidate', () => {
    expect(hasAdminKeptAlive([row('DISMISSED', 'admin@pl.xyz')])).toBe(true);
    expect(hasAdminKeptAlive([row('REACTIVATED', 'system')])).toBe(true);
  });

  it('ignores system dismissals, open or confirmed candidates and Affinity candidates', () => {
    expect(
      hasAdminKeptAlive([
        row('DISMISSED', 'system'),
        row('OPEN', null),
        row('CONFIRMED', 'admin@pl.xyz'),
        row('DISMISSED', 'admin@pl.xyz', 'AFFINITY'),
      ])
    ).toBe(false);
  });
});
