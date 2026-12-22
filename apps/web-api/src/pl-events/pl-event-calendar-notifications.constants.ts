import { ResponsePLEventCalendarNotifications } from 'libs/contracts/src/schema/pl-event-calendar';

/** On only for `true`, in any letter case and spacing: SSM may hold `True`. */
const isOn = (value: string | undefined): boolean => value?.trim().toLowerCase() === 'true';

/**
 * Which calendar notifications are on (LAB-3751), both off by default. Email needs in-app on, so the pages never
 * promise an email alone. Read on each call, but a deployed service gets a new value only with a redeploy.
 */
export function calendarNotificationSwitches(
  env: NodeJS.ProcessEnv = process.env
): ResponsePLEventCalendarNotifications {
  const inApp = isOn(env.EVENT_CALENDAR_IN_APP_ENABLED);
  return { inApp, email: inApp && isOn(env.EVENT_CALENDAR_EMAIL_ENABLED) };
}
