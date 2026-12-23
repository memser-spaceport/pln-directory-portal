import { z } from 'zod';

/**
 * The calendar emails (LAB-3751): per-calendar frequency in email settings, and the signed links of every email
 * ("Unsubscribe from X" stops one calendar, the footer "Unsubscribe" stops them all). A leaf module (only `zod`) so
 * Jest can load it; the routes are plain Nest controller methods that `safeParse` these and answer 400 themselves.
 */

export const CALENDAR_EMAIL_FREQUENCIES = ['WEEKLY', 'INSTANT', 'OFF'] as const;
export const CalendarEmailFrequencySchema = z.enum(CALENDAR_EMAIL_FREQUENCIES);
export type CalendarEmailFrequency = z.infer<typeof CalendarEmailFrequencySchema>;

export const CALENDAR_EMAIL_KINDS = ['FOCUS_AREA', 'CITY', 'EVENT_CALENDAR'] as const;
export const CalendarEmailKindSchema = z.enum(CALENDAR_EMAIL_KINDS);

/** One calendar of the member: a followed focus area, city or shared calendar, or their own (`own`). */
export const CalendarEmailSettingsCalendarSchema = z.object({
  kind: CalendarEmailKindSchema,
  /** Focus area code, city, or calendar uid. */
  value: z.string(),
  name: z.string().nullable(),
  own: z.boolean(),
  frequency: CalendarEmailFrequencySchema,
});
export type CalendarEmailSettingsCalendar = z.infer<typeof CalendarEmailSettingsCalendarSchema>;

/**
 * `GET` and `PUT v1/notification/settings/:memberUid/calendar-update-emails`, signed in, the member themself only.
 * `calendars`: the ones the member can open now, in "Your calendars" order (own calendars while their notices are on,
 * then focus areas, cities, shared calendars).
 */
export const CalendarUpdateEmailsSettingsResponseSchema = z.object({
  memberUid: z.string(),
  calendarUpdateEmailsEnabled: z.boolean(),
  calendars: z.array(CalendarEmailSettingsCalendarSchema),
});
export type CalendarUpdateEmailsSettingsResponse = z.infer<typeof CalendarUpdateEmailsSettingsResponseSchema>;

/**
 * `PUT`: any of the three, at least one. `all` sets every listed calendar (and, unless OFF, turns the emails back on);
 * `calendars` then sets single ones; a calendar not in the GET list is a 400.
 */
export const UpdateCalendarUpdateEmailsSettingsSchema = z
  .object({
    calendarUpdateEmailsEnabled: z.boolean().optional(),
    all: CalendarEmailFrequencySchema.optional(),
    calendars: z
      .array(
        z
          .object({ kind: CalendarEmailKindSchema, value: z.string().min(1), frequency: CalendarEmailFrequencySchema })
          .strict()
      )
      .max(500)
      .optional(),
  })
  .strict()
  .refine((body) => body.calendarUpdateEmailsEnabled !== undefined || !!body.all || !!body.calendars?.length, {
    message: 'Send calendarUpdateEmailsEnabled, all or calendars',
  });
export type UpdateCalendarUpdateEmailsSettings = z.infer<typeof UpdateCalendarUpdateEmailsSettingsSchema>;

/**
 * `POST v1/calendar-update-emails/read`, `/stop` and `/resume`, public. The token comes in the JSON body or, for a mail
 * client's List-Unsubscribe one-click POST (form body `List-Unsubscribe=One-Click`), in the `token` query of `/stop`.
 */
export const CalendarUpdateEmailsTokenRequestSchema = z.object({
  token: z.string().trim().min(1),
});
export type CalendarUpdateEmailsTokenRequest = z.infer<typeof CalendarUpdateEmailsTokenRequestSchema>;

export const CalendarUpdateEmailsLinkResponseSchema = z.object({
  /** The member's email only when it is still the address the email went to (the token's `emailHash`), else null. */
  email: z.string().nullable(),
  scope: z.enum(['calendar', 'all']),
  /** The calendar's name for a calendar link; null for `all`, or when the member can no longer open it. */
  calendarName: z.string().nullable(),
  calendarUpdateEmailsEnabled: z.boolean(),
  /** That calendar's frequency for a calendar link; null for `all`, or when the member no longer has it. */
  frequency: CalendarEmailFrequencySchema.nullable(),
});
export type CalendarUpdateEmailsLinkResponse = z.infer<typeof CalendarUpdateEmailsLinkResponseSchema>;
