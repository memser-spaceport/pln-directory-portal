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
 * When the email goes: daily at 14:00 UTC, one email per member and UTC day. The cron can be replaced with
 * `EVENT_CALENDAR_EMAIL_CRON`; the one-a-day claim (`PLEventCalendarEmail`, unique member + UTC day) stays.
 */
export const CALENDAR_EMAIL_SCHEDULE = { cron: '0 14 * * *', timeZone: 'UTC' } as const;

/**
 * Changes this old are not sent any more: with a daily run that is the day since the last one, plus one missed run.
 * Nobody gets a backlog after the email was off or in a dry run for longer.
 */
export const CALENDAR_EMAIL_ITEM_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;

/** SES calls per email when SES refused it before taking it (throttling, a 4xx, no connection). */
export const CALENDAR_EMAIL_SEND_ATTEMPTS = 3;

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
