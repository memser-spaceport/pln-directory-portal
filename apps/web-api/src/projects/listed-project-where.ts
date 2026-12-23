import { Prisma } from '@prisma/client';

/** Projects are listed only when their creator is an approved member. */
export const APPROVED_CREATOR_WHERE: Prisma.ProjectWhereInput = {
  creator: { memberApproval: { state: { in: ['APPROVED'] } } },
};

/** The projects a visitor can find in the project list, whatever their status. */
export const LISTED_PROJECT_WHERE: Prisma.ProjectWhereInput = { isDeleted: false, ...APPROVED_CREATOR_WHERE };
