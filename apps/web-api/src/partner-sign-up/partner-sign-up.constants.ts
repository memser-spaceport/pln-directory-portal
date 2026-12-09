import { z } from 'zod';
import { NEURO_ATLAS_READER_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';

/**
 * Partner apps whose readers may create a LabOS account from the partner's sign-in (LAB-3563). The key is what the
 * LabOS sign-in page sends as `partner`; it is also stored as the member's `signUpSource`.
 */
export const SIGN_UP_PARTNERS = {
  'neuro-atlas': { policyCode: NEURO_ATLAS_READER_POLICY_CODE },
} as const;

export type SignUpPartner = keyof typeof SIGN_UP_PARTNERS;

export const PartnerSignUpSchema = z.object({
  partner: z.enum(Object.keys(SIGN_UP_PARTNERS) as [SignUpPartner, ...SignUpPartner[]]),
  name: z.string().trim().min(1).max(100),
  /** The reader accepted the Terms of Service and the Privacy Policy on the sign-up form. */
  agreed: z.literal(true),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
});

export type PartnerSignUpInput = z.infer<typeof PartnerSignUpSchema>;
