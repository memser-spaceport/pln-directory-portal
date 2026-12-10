import { parseReferral } from './member-referral';

describe('parseReferral', () => {
  it('keeps a code with a known link type', () => {
    expect(parseReferral({ referralCode: 'Ab12_-cdEf34', referralLinkType: 'invite' })).toEqual({
      referralCode: 'Ab12_-cdEf34',
      referralLinkType: 'invite',
    });
    expect(parseReferral({ referralCode: ' code ', referralLinkType: 'digest' })).toEqual({
      referralCode: 'code',
      referralLinkType: 'digest',
    });
    expect(parseReferral({ referralCode: 'jobcode', referralLinkType: 'job_share' })?.referralLinkType).toBe(
      'job_share'
    );
  });

  it('drops an incomplete or unknown pair', () => {
    expect(parseReferral({})).toBeNull();
    expect(parseReferral({ referralCode: 'code' })).toBeNull();
    expect(parseReferral({ referralLinkType: 'invite' })).toBeNull();
    expect(parseReferral({ referralCode: 'code', referralLinkType: 'email' })).toBeNull();
    expect(parseReferral({ referralCode: 'has space', referralLinkType: 'invite' })).toBeNull();
    expect(parseReferral({ referralCode: 'x'.repeat(65), referralLinkType: 'invite' })).toBeNull();
  });
});
