import { z } from 'zod';

/**
 * The daily calendar update email (LAB-3751): its stop link, "Turn them back on" and the email-settings preference.
 * Same shapes as the activation emails' (`activation-emails.ts`). A leaf module (only `zod`) so Jest can load it; the
 * routes are plain Nest controller methods that `safeParse` these and answer 400 themselves.
 */

/**
 * `POST v1/calendar-update-emails/stop` and `/resume`, public. The token comes in the JSON body or, for a mail client's
 * List-Unsubscribe one-click POST (form body `List-Unsubscribe=One-Click`), in the `token` query.
 */
export const CalendarUpdateEmailsTokenRequestSchema = z.object({
  token: z.string().trim().min(1),
});
export type CalendarUpdateEmailsTokenRequest = z.infer<typeof CalendarUpdateEmailsTokenRequestSchema>;

export const CalendarUpdateEmailsLinkResponseSchema = z.object({
  /** The member's email only when it is still the address the email went to (the token's `emailHash`), else null. */
  email: z.string().nullable(),
  calendarUpdateEmailsEnabled: z.boolean(),
});
export type CalendarUpdateEmailsLinkResponse = z.infer<typeof CalendarUpdateEmailsLinkResponseSchema>;

/** `PUT v1/notification/settings/:memberUid/calendar-update-emails`, signed in, the member themself. */
export const UpdateCalendarUpdateEmailsSettingsSchema = z.object({
  calendarUpdateEmailsEnabled: z.boolean(),
});
export type UpdateCalendarUpdateEmailsSettings = z.infer<typeof UpdateCalendarUpdateEmailsSettingsSchema>;

/** `GET` and `PUT v1/notification/settings/:memberUid/calendar-update-emails`. */
export const CalendarUpdateEmailsSettingsResponseSchema = z.object({
  memberUid: z.string(),
  calendarUpdateEmailsEnabled: z.boolean(),
});
export type CalendarUpdateEmailsSettingsResponse = z.infer<typeof CalendarUpdateEmailsSettingsResponseSchema>;
