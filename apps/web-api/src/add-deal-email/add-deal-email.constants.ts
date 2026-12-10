import type { Prisma } from '@prisma/client';

/** F2 "Add a deal" (LAB-3598): the one-off activation email to leads of network teams with a product and no deal. */

/** The F2 links carry this, on top of the shared activation parameters. */
export const F2_UTM_CAMPAIGN = 'utm_campaign=f2';

/** F2 reaches the send path only while this is `true`. Off, a run lists who would get it and sends nothing. */
export function isF2Enabled(): boolean {
  return process.env.ACTIVATION_F2_ENABLED === 'true';
}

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
