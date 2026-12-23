## Why

Members who subscribe to calendars should hear about new and changed events by email too, as the Figma (13642:1002) shows: a new event and a change right away when they come soon, and one email a week with everything else. Stage 1 (LAB-3751 in-app notices) finds the changes; nothing mails them yet.

## What Changes

- The scan also writes an email item per member and change, with the in-app notices' recipient rule.
- Right away (every minute): S1 for a new event, S2 for a new date, time or place, or a removal, when the event (S2: its old or new start) is before the member's next weekly send, Monday 08:00 their time; or for every event of an "As it happens" calendar. 3 a day, then one combined email at the next hourly run.
- Weekly (hourly job): S3 from Monday 08:00 to the end of that Monday in the member's zone, once per ISO week.
- A frequency per calendar (weekly by default, as it happens, off) and the member-wide switch, in email settings and through signed links: one calendar or all.
- Each email is claimed once (member + send key) before SES is called; a row left claimed counts as sent.
- Off by default; a dry run unless `EVENT_CALENDAR_EMAIL_DRY_RUN` is `false`; `IS_EMAIL_ENABLED` still gates SES.

## Capabilities

### Modified Capabilities

- `event-calendars`: the calendar emails, their settings and their links.

## Impact

- Migration `20261223120000_event_calendar_emails`, additive: `PLEventCalendarEmailItem`, `PLEventCalendarEmail`, `PLEventCalendarEmailState`, `PLEventCalendarEmailSetting`, `NotificationSetting.calendarUpdateEmailsEnabled` (default true), `PLEventCalendar.ownerNotifiedAt`.
- Routes: `GET`/`PUT v1/notification/settings/:memberUid/calendar-update-emails`; public `POST v1/calendar-update-emails/read`, `/stop`, `/resume`.
- Env: `EVENT_CALENDAR_EMAIL_ENABLED`, `EVENT_CALENDAR_EMAIL_DRY_RUN`, `EVENT_CALENDAR_INSTANT_EMAIL_CRON`, `EVENT_CALENDAR_EMAIL_CRON`.
- Frontend: email settings block, the stop page `/settings/email/calendar-updates/stop`, and the email images in `public/images/email/` before the backend sends.
