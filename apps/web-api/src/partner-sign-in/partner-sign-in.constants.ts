import { createHash } from 'crypto';
import { z } from 'zod';
import { SIGN_UP_PARTNERS, SignUpPartner } from '../partner-sign-up/partner-sign-up.constants';

/** Cache keys hold a hash, never the code, token or state itself. */
export function cacheKey(kind: string, value: string): string {
  const env = process.env.ENVIRONMENT ?? 'local';
  return `${env}:partner-sign-in:${kind}:${createHash('sha256').update(value).digest('hex')}`;
}

/** The `state` a partner app passes through a Google or GitHub sign-in, as for `/sign-in/authorize`. */
export const APP_STATE = /^[A-Za-z0-9_-]{20,100}$/;

/** How long a started Google/GitHub sign-in, and a reader's proved email waiting for a name, are kept. */
export const OAUTH_TTL_SECONDS = 10 * 60;
export const SIGN_UP_TICKET_TTL_SECONDS = 15 * 60;

/** Email codes: per address and per window, and wrong guesses per code. */
export const EMAIL_CODE_LIMIT = { max: 5, windowSeconds: 15 * 60 };
export const EMAIL_VERIFY_ATTEMPTS = 5;

const partner = z.enum(Object.keys(SIGN_UP_PARTNERS) as [SignUpPartner, ...SignUpPartner[]]);
const email = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
const name = z.string().trim().min(1).max(100);

export const SendEmailCodeSchema = z.object({ email });

export const VerifyEmailCodeSchema = z.object({
  partner,
  token: z.string().min(1).max(2000),
  code: z.string().trim().min(1).max(20),
  /** A reader who filled in the sign-up form first: their account is created if the email has none. */
  signUp: z.object({ name, agreed: z.literal(true) }).optional(),
});

export const CompleteSignUpSchema = z.object({
  signUpToken: z.string().min(1).max(200),
  name,
  agreed: z.literal(true),
});

export type VerifyEmailCodeInput = z.infer<typeof VerifyEmailCodeSchema>;
export type CompleteSignUpInput = z.infer<typeof CompleteSignUpSchema>;
