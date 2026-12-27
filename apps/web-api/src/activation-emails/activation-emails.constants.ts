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
  /** "Update your team", to team leads (LAB-3606). The gap and `TEAM_UPDATE_REPEAT_DAYS`. Copied to `LABOS_EMAIL`, same as F1. */
  'team-update',
  /** T2 "Viewed a team", to the viewer (LAB-3625). The gap, then once per viewer and team (`teamUid`), ever. */
  'viewed-team',
  /** T3 "Viewed a member", to the viewer (LAB-3626, built as LAB-3600). The gap, then once per viewer and viewed member, ever. */
  'viewed-member',
  /**
   * "Find candidates for your roles", the Candidates page launch, to the leads of the selected teams and to members with the admin Candidates flag (LAB-3728).
   * A one-time run: once per member, ever, and not held back by the gap (`GAP_EXEMPT_KINDS`).
   */
  'candidates-launch',
] as const;
export type ActivationEmailKind = typeof ACTIVATION_EMAIL_KINDS[number];

/**
 * The gap between any two activation emails to one member, every kind (LAB-3566): none sent on today's UTC date or
 * the 6 UTC dates before it. Counted in UTC dates, not hours: last week's 09:00 send went out a few seconds or
 * minutes after 09:00, so a rolling 7 x 24 h would block next week's 09:00 run and every weekly email would slip
 * to every other week.
 */
export const ACTIVATION_EMAIL_GAP_DAYS = 7;

/**
 * Kinds that go out whatever activation email the member got in the gap (LAB-3728: everyone in the audience gets the
 * launch email on launch day). Their own sends still count for the gap of every other kind.
 */
export const GAP_EXEMPT_KINDS: readonly ActivationEmailKind[] = ['candidates-launch'];

/** The same team gets F1 again only after this many days (rolling, from `sentAt`). Other teams are not blocked. */
export const F1_REPEAT_DAYS = 14;

/**
 * A member gets M1 again only after this many UTC dates (LAB-3566), as for the gap. Equal to
 * `MEMBER_VIEWERS_WINDOW_DAYS`, so each M1 covers views the last one did not.
 */
export const M1_REPEAT_DAYS = 30;

/** A member gets J3 again only after this many UTC dates (LAB-3566), as for the gap. */
export const J3_REPEAT_DAYS = 30;

/**
 * A lead gets "update your team" again, about any team, only after this many UTC dates (LAB-3606), as for the gap, so a
 * weekly cron can reach them every second week. Anuj may ask for 30 (LAB-3561).
 */
export const TEAM_UPDATE_REPEAT_DAYS = 14;

/**
 * T2 "Viewed a team" and T3 "Viewed a member" together (LAB-3624): a member gets one of them only when neither went out
 * on today's UTC date or the 29 UTC dates before it, as for M1 and J3. Without it the 7-day gap alone would let a member
 * who browses every week get T2 or T3 every Thursday or Friday, and F1, "update your team", J3 and M1 would never reach
 * them.
 */
export const TEAM_MEMBER_FALLBACK_REPEAT_DAYS = 30;

/** The kinds `TEAM_MEMBER_FALLBACK_REPEAT_DAYS` counts together. */
export const TEAM_MEMBER_FALLBACK_KINDS: readonly ActivationEmailKind[] = ['viewed-team', 'viewed-member'];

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
