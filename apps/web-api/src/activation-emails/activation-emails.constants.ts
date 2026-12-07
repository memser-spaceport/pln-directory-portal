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
  /** M1 "Who viewed your profile", to members (LAB-3547). Plain 90-day cap, not copied to `LABOS_EMAIL`. */
  'member-viewers',
] as const;
export type ActivationEmailKind = typeof ACTIVATION_EMAIL_KINDS[number];

/** One activation email, of any kind, per member in this many days. F1 does not use this cap. */
export const ACTIVATION_EMAIL_CAP_DAYS = 90;

/** The same team gets F1 again only after this many days. Other teams are not blocked. */
export const F1_REPEAT_DAYS = 14;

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

/** `ACTIVATION_EMAIL_DRY_RUN` is on unless it is exactly `false`. */
export function isActivationEmailDryRun(value: string | undefined): boolean {
  return value !== 'false';
}

export const ACTIVATION_EMAIL_UTM = 'utm_source=activation_email&utm_medium=email';

export const DAY_MS = 24 * 60 * 60 * 1000;
