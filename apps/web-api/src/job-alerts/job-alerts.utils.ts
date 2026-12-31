import { createHash } from 'crypto';
import type { JobAlertFilterState } from 'libs/contracts/src/schema/job-alert';
import { seniorityLabel, seniorityValue } from '../job-openings/seniority-level';

const trimAndDedupe = (values: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.sort((a, b) => a.localeCompare(b));
};

export const canonicalizeFilterState = (input: JobAlertFilterState): JobAlertFilterState => {
  return {
    q: input.q?.trim() || undefined,
    roleCategory: trimAndDedupe(input.roleCategory ?? []),
    seniority: trimAndDedupe(trimAndDedupe(input.seniority ?? []).map(seniorityValue)),
    focus: trimAndDedupe(input.focus ?? []),
    location: trimAndDedupe(input.location ?? []),
    workMode: trimAndDedupe(input.workMode ?? []),
  };
};

/**
 * The one way to read a stored alert (LAB-3838): short seniority labels come out as the board's values. The row keeps
 * its text and its hash until the member saves the alert again.
 */
export const readFilterState = (stored: unknown): JobAlertFilterState =>
  canonicalizeFilterState((stored ?? {}) as JobAlertFilterState);

export const hashFilterState = (canonical: JobAlertFilterState): string => {
  const stable = JSON.stringify(
    {
      q: canonical.q?.toLowerCase() ?? '',
      roleCategory: canonical.roleCategory.map((v) => v.toLowerCase()),
      seniority: canonical.seniority.map((v) => v.toLowerCase()),
      focus: canonical.focus.map((v) => v.toLowerCase()),
      location: canonical.location.map((v) => v.toLowerCase()),
      workMode: canonical.workMode.map((v) => v.toLowerCase()),
    },
    Object.keys({ q: 0, roleCategory: 0, seniority: 0, focus: 0, location: 0, workMode: 0 }).sort()
  );
  return createHash('sha256').update(stable).digest('hex');
};

export const generateAutoName = (canonical: JobAlertFilterState, maxLen = 60): string => {
  const parts: string[] = [];
  if (canonical.roleCategory.length) parts.push(canonical.roleCategory.join(', '));
  if (canonical.seniority.length) parts.push(canonical.seniority.map(seniorityLabel).join(', '));
  if (canonical.focus.length) parts.push(canonical.focus.join(', '));
  if (canonical.workMode.length) parts.push(canonical.workMode.join(', '));
  if (canonical.q) parts.push(`"${canonical.q}"`);
  const joined = parts.join(' · ') || 'Job alert';
  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, maxLen - 1).trimEnd()}…`;
};
