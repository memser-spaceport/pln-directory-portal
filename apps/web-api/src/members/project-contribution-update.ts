import { Prisma } from '@prisma/client';
import { pickColumns } from '../utils/helper/helper';

/** Saves an edited project contribution: its own columns only. */
export function saveContribution(tx: Prisma.TransactionClient, contribution: { uid: string }) {
  return tx.projectContribution.update({
    where: { uid: contribution.uid },
    data: pickColumns(contribution, Prisma.ProjectContributionScalarFieldEnum),
  });
}
