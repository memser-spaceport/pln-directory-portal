import { ResponsePLEventCalendarNotifications } from 'libs/contracts/src/schema/pl-event-calendar';

/** On only for `true`, in any letter case and spacing: SSM may hold `True`. */
const isOn = (value: string | undefined): boolean => value?.trim().toLowerCase() === 'true';

/**
 * The daily calendar update email (LAB-3751): `off`, `dry-run` (logs who would get what, writes nothing a real run
 * needs) or `on`. Off unless `EVENT_CALENDAR_EMAIL_ENABLED` is `true` and in-app notices are on (the scan finds the
 * changes); a dry run unless `EVENT_CALENDAR_EMAIL_DRY_RUN` is `false`. `IS_EMAIL_ENABLED` still decides whether SES is
 * called at all, as for the activation emails.
 */
export function calendarEmailMode(env: NodeJS.ProcessEnv = process.env): 'off' | 'dry-run' | 'on' {
  if (!isOn(env.EVENT_CALENDAR_IN_APP_ENABLED) || !isOn(env.EVENT_CALENDAR_EMAIL_ENABLED)) return 'off';
  return env.EVENT_CALENDAR_EMAIL_DRY_RUN?.trim().toLowerCase() === 'false' ? 'on' : 'dry-run';
}

/**
 * The preview route of the calendar emails (LAB-3751), for QA on feature envs: on only for exactly `true`. NEVER set it on
 * prod: its answer holds the names of private calendars and live signed stop links.
 */
export function calendarEmailPreviewEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED === 'true';
}

/**
 * Which calendar notifications are on (LAB-3751), both off by default. `email` only when emails really go out (not in
 * a dry run), so the pages never promise an email that is not sent. Read on each call, but a deployed service gets a
 * new value only with a redeploy.
 */
export function calendarNotificationSwitches(
  env: NodeJS.ProcessEnv = process.env
): ResponsePLEventCalendarNotifications {
  return { inApp: isOn(env.EVENT_CALENDAR_IN_APP_ENABLED), email: calendarEmailMode(env) === 'on' };
}

/**
 * When the emails go (LAB-3751). Right-away emails (S1, S2) every minute, after the scan's 2-minute settle; the hourly
 * run sends the combined email and the weekly one (S3, from Monday 08:00 in the member's zone to the end of their
 * Monday, `CALENDAR_WEEKLY_SEND` in `pl-event-calendar-email-timing.ts`). Each cron can be replaced with
 * `EVENT_CALENDAR_INSTANT_EMAIL_CRON` and `EVENT_CALENDAR_EMAIL_CRON`; the claims stay.
 */
export const CALENDAR_EMAIL_SCHEDULE = {
  instant: { cron: '30 * * * * *', timeZone: 'UTC' },
  hourly: { cron: '0 5 * * * *', timeZone: 'UTC' },
} as const;

/**
 * Changes this old do not go right away any more (they still go in the weekly email, and a held one in the combined
 * email): a missed run or a short outage is caught up.
 */
export const CALENDAR_EMAIL_ITEM_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * A real run this long after the last real one (`lastRunAt`; a dry run does not count) closes every open item in both
 * lanes but the newest (`CALENDAR_EMAIL_GAP_KEEP_MS`): the time the email was off, in a dry run or down gives nobody a
 * backlog. A shorter outage (a day) is caught up.
 */
export const CALENDAR_EMAIL_MAX_GAP_MS = 3 * 24 * 60 * 60 * 1000;

/** After such a gap, items the scan wrote this recently still go: the scan runs every minute, as the email does. */
export const CALENDAR_EMAIL_GAP_KEEP_MS = 10 * 60 * 1000;

/** Events listed in a weekly or combined email; past it, "And N more" links the calendars page. */
export const CALENDAR_EMAIL_LIST_CAP = 10;

/** Right-away emails per member and local day; the rest go together in the next combined email. */
export const CALENDAR_INSTANT_EMAILS_PER_DAY = 3;

/** SES calls per email when SES refused it before taking it (throttling, a 4xx, no connection). */
export const CALENDAR_EMAIL_SEND_ATTEMPTS = 3;

/** Runs that may try one email (member + send key) after SES refused every call of a run. */
export const CALENDAR_EMAIL_FAILED_RUNS = 3;

/**
 * THE ONE PLACE that decides which subscriptions bring calendar emails (Q2): a follow, or an owner's calendar, counts
 * from the returned time on; `undefined` counts every subscription. Default: only those made at or after the first real
 * email run (`emailSendingStartedAt`), as the pages promised only in-app notices before it; before that run, none.
 *
 * To let earlier subscribers get emails too, return `undefined` here. Nothing else changes.
 */
export function calendarEmailSubscribedFrom(emailSendingStartedAt: Date | null, now: Date): Date | undefined {
  return emailSendingStartedAt ?? now;
}
