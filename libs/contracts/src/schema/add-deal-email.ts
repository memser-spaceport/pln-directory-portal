/**
 * The "Add a deal" rule F2 (LAB-3598): why it does not apply to a live team, the first failing check in this order.
 * `not-network-team` is an L0 team, `deal-listed` has a draft or active deal or an approved submission, `deal-submitted`
 * has a submission waiting for review.
 */
export const ADD_DEAL_RUN_TEAM_STATUSES = ['not-network-team', 'no-product', 'deal-listed', 'deal-submitted'] as const;
export type AddDealRunTeamStatus = typeof ADD_DEAL_RUN_TEAM_STATUSES[number];
