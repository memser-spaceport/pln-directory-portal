import { z } from 'zod';

/**
 * Activation emails (LAB-3506): the stop link, "Turn them back on" and the email-settings preference.
 *
 * A leaf module (only `zod`) so Jest can load it. The routes are plain Nest controller methods that
 * `safeParse` these and answer 400 themselves; there is no ts-rest router for them.
 */

/**
 * `POST v1/activation-emails/stop` and `/resume`, public. The token comes in the JSON body or, for a mail client's
 * List-Unsubscribe one-click POST (form body `List-Unsubscribe=One-Click`), in the `token` query.
 */
export const ActivationEmailsTokenRequestSchema = z.object({
  token: z.string().trim().min(1),
});
export type ActivationEmailsTokenRequest = z.infer<typeof ActivationEmailsTokenRequestSchema>;

export const ActivationEmailsLinkResponseSchema = z.object({
  /**
   * The member's email, for the page's "We won't send these to <email>" line. Null if the member has none, or if it
   * no longer matches the address the email went to (the token's `emailHash`), or the token has no `emailHash`.
   */
  email: z.string().nullable(),
  activationEmailsEnabled: z.boolean(),
});
export type ActivationEmailsLinkResponse = z.infer<typeof ActivationEmailsLinkResponseSchema>;

/** `PUT v1/notification/settings/:memberUid/activation-emails`, signed in, the member themself. */
export const UpdateActivationEmailsSettingsSchema = z.object({
  activationEmailsEnabled: z.boolean(),
});
export type UpdateActivationEmailsSettings = z.infer<typeof UpdateActivationEmailsSettingsSchema>;

/** `GET` and `PUT v1/notification/settings/:memberUid/activation-emails`. */
export const ActivationEmailsSettingsResponseSchema = z.object({
  memberUid: z.string(),
  activationEmailsEnabled: z.boolean(),
});
export type ActivationEmailsSettingsResponse = z.infer<typeof ActivationEmailsSettingsResponseSchema>;
