import { RECENT_FUNDING_MONTHS } from './team-funding.constants';
import { deriveFundingFlags, isRecentRound, recentFundingCutoff } from './team-funding-derivation';

describe('team funding derivation', () => {
  const now = new Date('2026-12-29T00:00:00.000Z');

  it('keeps the recent window at 3 months', () => {
    expect(RECENT_FUNDING_MONTHS).toBe(3);
  });

  it('marks a team open when any round is OPEN', () => {
    expect(
      deriveFundingFlags(
        [
          { status: 'CLOSED', announcedAt: new Date('2025-01-01T00:00:00.000Z') },
          { status: 'OPEN', announcedAt: null },
        ],
        now
      )
    ).toEqual({ isOpen: true, isRecent: false });
  });

  it('marks a closed round recent inside the 3-month window', () => {
    expect(isRecentRound({ status: 'CLOSED', announcedAt: new Date('2026-11-01T00:00:00.000Z') }, now)).toBe(true);
    expect(deriveFundingFlags([{ status: 'CLOSED', announcedAt: new Date('2026-11-01T00:00:00.000Z') }], now)).toEqual({
      isOpen: false,
      isRecent: true,
    });
  });

  it('does not mark a closed round recent after 3 months', () => {
    const cutoff = recentFundingCutoff(now);
    const older = new Date(cutoff.getTime() - 24 * 60 * 60 * 1000);
    expect(isRecentRound({ status: 'CLOSED', announcedAt: older }, now)).toBe(false);
  });

  it('does not treat an OPEN round as recent', () => {
    expect(isRecentRound({ status: 'OPEN', announcedAt: now }, now)).toBe(false);
  });
});
