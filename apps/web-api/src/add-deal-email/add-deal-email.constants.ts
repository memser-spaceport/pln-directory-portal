import type { Prisma } from '@prisma/client';

/** The "Add a deal" rule F2 (LAB-3598): network teams with a product and no deal. An item rule, not an email (LAB-3605). */

/**
 * Whether F2 asks for a product (`no-product`). "Update your team" keeps this for now; whether its deal row should drop
 * it is open with Anuj (LAB-3640). Setting it to `false` drops the check and reads every live team.
 */
export const ADD_DEAL_REQUIRES_PRODUCT = true;

/** The team's product: a project it maintains that is not deleted. */
export const LIVE_PROJECT_WHERE: Prisma.ProjectWhereInput = { isDeleted: false };

/**
 * A listed deal: every status but `DEACTIVATED`, the only one that takes a deal down (the enum has no archived or
 * deleted status). A `DRAFT` counts: the deal is already being prepared.
 */
export const LISTED_DEAL_WHERE: Prisma.DealWhereInput = { status: { not: 'DEACTIVATED' } };

/** A deal submission that waits for review. */
export const OPEN_SUBMISSION_WHERE: Prisma.DealSubmissionWhereInput = { status: 'OPEN' };

/**
 * The team's own submissions that count: waiting for review, or approved. An approved one became a deal, and that deal
 * often has no `vendorTeamUid`, so the submission is the only link to the team.
 */
export const AUTHOR_SUBMISSION_WHERE: Prisma.DealSubmissionWhereInput = { status: { in: ['OPEN', 'APPROVED'] } };

/**
 * A vendor typed as text and linked to no team. The public submit form and the back office's "Use ..." option store
 * only the name, so it is compared with the team name (`vendorNameKey`).
 */
export const UNLINKED_VENDOR_WHERE = { vendorTeamUid: null };

/** A vendor or team name as compared: trimmed, without letter case. */
export function vendorNameKey(name: string | null): string {
  return (name ?? '').trim().toLowerCase();
}
