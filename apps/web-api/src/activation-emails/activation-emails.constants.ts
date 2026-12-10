/**
 * Activation emails (LAB-3399): one-action emails to members who stopped coming back. The shared send rules,
 * stop link and preference live in this module (LAB-3506); each email adds only its trigger and content.
 */

/** The emails that go through `ActivationEmailService.send`, stored as `ActivationEmailSend.kind`. */
export const ACTIVATION_EMAIL_KINDS = [
  /** F1 "Who viewed your team", to team leads (LAB-3504). */
  'team-viewers',
  /** J3 "New roles for you", to Job Aspirants (LAB-3505). */
  'new-roles',
  /** M1 "Who viewed your profile", to members (LAB-3547). The gap and `M1_REPEAT_DAYS`. Copied to `LABOS_EMAIL`, same as F1. */
  'member-viewers',
  /** F4 "Set up Office Hours", to team leads with no Office Hours (LAB-3596). The gap and `F4_REPEAT_DAYS`. */
  'office-hours',
  /** F3 "Add events you're going to", to team leads (LAB-3599). The gap and `F3_REPEAT_DAYS`. */
  'team-events',
  /** F2 "Add a deal", to leads of network teams with a product and no deal (LAB-3598). The gap, and once per lead and team, ever. */
  'add-deal',
  /** T2 "Viewed a member", to the viewer (LAB-3600). The gap, then once per viewer and viewed member, ever. */
  'viewed-member',
] as const;
export type ActivationEmailKind = typeof ACTIVATION_EMAIL_KINDS[number];

/**
 * The gap between any two activation emails to one member, every kind (LAB-3566): none sent on today's UTC date or
 * the 6 UTC dates before it. Counted in UTC dates, not hours: last week's 09:00 send went out a few seconds or
 * minutes after 09:00, so a rolling 7 x 24 h would block next week's 09:00 run and every weekly email would slip
 * to every other week.
 */
export const ACTIVATION_EMAIL_GAP_DAYS = 7;

/** The same team gets F1 again only after this many days (rolling, from `sentAt`). Other teams are not blocked. */
export const F1_REPEAT_DAYS = 14;

/**
 * A member gets M1 again only after this many UTC dates (LAB-3566), as for the gap. Equal to
 * `MEMBER_VIEWERS_WINDOW_DAYS`, so each M1 covers views the last one did not.
 */
export const M1_REPEAT_DAYS = 30;

/** A member gets J3 again only after this many UTC dates (LAB-3566), as for the gap. */
export const J3_REPEAT_DAYS = 30;

/** A member gets F4 again only after this many UTC dates (LAB-3596), as for the gap. */
export const F4_REPEAT_DAYS = 30;

/** A member gets F3 about the same team again only after this many UTC dates (LAB-3599). Other teams are not blocked. */
export const F3_REPEAT_DAYS = 30;

/** A profile-prompt email waits this many days after a member's (or the team's) last profile update. */
export const PROFILE_UPDATE_PAUSE_DAYS = 90;

/** `MemberActivity.lastSeenAt` is written at most this often per member. */
export const LAST_SEEN_THROTTLE_MS = 60 * 60 * 1000;

/** Largest number of members the in-memory last-seen throttle remembers per pod. */
export const LAST_SEEN_CACHE_MAX_ENTRIES = 10_000;

/**
 * Paths whose requests never count as coming back to the site: an AI client (`/mcp`, `v1/mcp`) and
 * service-to-service routes.
 */
export const LAST_SEEN_SKIPPED_PATH_PREFIXES = ['/mcp', '/v1/mcp', '/v1/service', '/v1/integrations'] as const;

/** `ACTIVATION_EMAIL_DRY_RUN` is on unless the value is `false` in any letter case. */
export function isActivationEmailDryRun(value: string | undefined): boolean {
  return value?.toLowerCase() !== 'false';
}

export const ACTIVATION_EMAIL_UTM = 'utm_source=activation_email&utm_medium=email';

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 00:00 UTC of the first date of a window of `days` UTC dates that ends with `now`'s date (today included). A send at
 * or after it falls inside the window.
 */
export function utcDateWindowStart(now: Date, days: number): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(today - (days - 1) * DAY_MS);
}
