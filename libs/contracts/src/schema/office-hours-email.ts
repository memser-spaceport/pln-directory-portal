/**
 * The "Set up Office Hours" rule F4 (LAB-3596): whether it applies to a member (`ran`), else the first failing check in
 * this order.
 */
export const OFFICE_HOURS_RUN_MEMBER_STATUSES = [
  'unknown-member',
  'rejected',
  'not-team-lead',
  'has-office-hours',
  'too-few-viewers',
  'no-office-hours-access',
  'ran',
] as const;
export type OfficeHoursRunMemberStatus = typeof OFFICE_HOURS_RUN_MEMBER_STATUSES[number];
