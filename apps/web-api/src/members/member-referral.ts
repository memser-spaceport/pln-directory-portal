const REFERRAL_LINK_TYPES = ['invite', 'digest', 'job_share'] as const;

export type ReferralLinkType = (typeof REFERRAL_LINK_TYPES)[number];

const CODE = /^[A-Za-z0-9_-]{1,64}$/;

export type SignUpReferral = { referralCode: string; referralLinkType: ReferralLinkType };

/** A code and a known link type, or nothing. An unknown pair must not fail sign-up. */
export function parseReferral(input: { referralCode?: unknown; referralLinkType?: unknown }): SignUpReferral | null {
  if (typeof input.referralCode !== 'string' || typeof input.referralLinkType !== 'string') return null;
  const referralCode = input.referralCode.trim();
  if (!CODE.test(referralCode)) return null;
  if (!REFERRAL_LINK_TYPES.includes(input.referralLinkType as ReferralLinkType)) return null;
  return { referralCode, referralLinkType: input.referralLinkType as ReferralLinkType };
}
