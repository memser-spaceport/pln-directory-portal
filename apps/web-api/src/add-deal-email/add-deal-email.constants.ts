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
