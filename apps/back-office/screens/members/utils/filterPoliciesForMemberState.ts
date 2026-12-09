import type { TMemberForm } from '../types/member';
import { JOB_ASPIRANT_POLICY_CODE, NEURO_ATLAS_READER_POLICY_CODE } from '../../../utils/constants';

type MemberStateValue = NonNullable<TMemberForm['memberStateStatus']>['value'];

// Policies a sign-up assigns before approval: Job Aspirant (Job Board) and Neuro Atlas Reader (sign-up from Neuro
// Atlas, LAB-3563). A member who is not yet Approved keeps them. Rejecting soft-deletes the member, so a Rejected
// member keeps no policies.
const SIGN_UP_POLICY_CODES = [JOB_ASPIRANT_POLICY_CODE, NEURO_ATLAS_READER_POLICY_CODE];

export function filterPoliciesForMemberState<T extends { value: string }>(
  policies: T[],
  memberState: MemberStateValue | undefined
): T[] {
  if (memberState === 'Approved') return policies;
  if (memberState === 'Rejected') return [];
  return policies.filter((policy) => SIGN_UP_POLICY_CODES.includes(policy.value));
}
