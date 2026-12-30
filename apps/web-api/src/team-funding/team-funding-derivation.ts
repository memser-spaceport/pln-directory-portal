import { RECENT_FUNDING_MONTHS } from './team-funding.constants';

export type FundingRoundForDerivation = {
  status: 'OPEN' | 'CLOSED';
  announcedAt: Date | null;
};

export function recentFundingCutoff(now: Date, months = RECENT_FUNDING_MONTHS): Date {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  return cutoff;
}

export function isOpenRound(round: FundingRoundForDerivation): boolean {
  return round.status === 'OPEN';
}

export function isRecentRound(round: FundingRoundForDerivation, now: Date, months = RECENT_FUNDING_MONTHS): boolean {
  if (round.status !== 'CLOSED' || !round.announcedAt) {
    return false;
  }
  return round.announcedAt.getTime() >= recentFundingCutoff(now, months).getTime();
}

export function deriveFundingFlags(
  rounds: FundingRoundForDerivation[],
  now: Date,
  months = RECENT_FUNDING_MONTHS
): { isOpen: boolean; isRecent: boolean } {
  return {
    isOpen: rounds.some(isOpenRound),
    isRecent: rounds.some((round) => isRecentRound(round, now, months)),
  };
}

export function decimalToNumber(
  value: { toNumber?: () => number } | number | string | null | undefined
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value.toNumber === 'function') {
    const parsed = value.toNumber();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function toIso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}
