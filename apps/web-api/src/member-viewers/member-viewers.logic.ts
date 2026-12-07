import type { MemberProfileMissingField } from 'libs/contracts/src/schema/member-viewers';
import { DAY_MS } from '../activation-emails/activation-emails.constants';
import { MEMBER_VIEWERS_WINDOW_DAYS } from './member-viewers.constants';

/**
 * Pure helpers of M1 "Who viewed your profile" (LAB-3547). The role of a viewer and the role mix come from F1
 * (`team-viewers.logic.ts`), so the page and the email use the same words for teams and members.
 */

/** The first UTC day of the window, `YYYY-MM-DD`: the last `MEMBER_VIEWERS_WINDOW_DAYS` UTC days, today included. */
export function memberWindowStartDay(now: Date): string {
  return new Date(now.getTime() - (MEMBER_VIEWERS_WINDOW_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
}

/** True when a profile text has no visible text: null, blank, or only HTML tags and `&nbsp;` (the bio is HTML). */
export function isBlankProfileText(value: string | null | undefined): boolean {
  if (!value) return true;
  return (
    value
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;|&#160;/gi, ' ')
      .trim() === ''
  );
}

/** The empty fields of a member profile, in display order: no bio text, no skill, no office hours. */
export function memberMissingFields(member: {
  bio: string | null;
  officeHours: string | null;
  skillCount: number;
}): MemberProfileMissingField[] {
  const missing: MemberProfileMissingField[] = [];
  if (isBlankProfileText(member.bio)) missing.push('bio');
  if (member.skillCount <= 0) missing.push('skills');
  if (isBlankProfileText(member.officeHours)) missing.push('officeHours');
  return missing;
}
