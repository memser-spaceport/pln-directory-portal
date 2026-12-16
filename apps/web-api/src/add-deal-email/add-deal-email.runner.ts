import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AddDealRunTeamStatus } from 'libs/contracts/src/schema/add-deal-email';
import { PrismaService } from '../shared/prisma.service';
import { LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';
import { isTeamHiddenFromPublic } from '../teams/team-public-visibility';
import {
  ADD_DEAL_REQUIRES_PRODUCT,
  AUTHOR_SUBMISSION_WHERE,
  LISTED_DEAL_WHERE,
  LIVE_PROJECT_WHERE,
  OPEN_SUBMISSION_WHERE,
  UNLINKED_VENDOR_WHERE,
  vendorNameKey,
} from './add-deal-email.constants';

/** A live team, with the first check it fails (`failedCheck`). */
export type AddDealTeam = {
  uid: string;
  name: string;
  shortDescription: string | null;
  failed: AddDealRunTeamStatus | null;
};

/** The relations hold at most one row each where only whether there is one matters. */
type TeamRow = {
  name: string;
  accessLevel: string | null;
  maintainingProjects: { uid: string }[];
  vendorDeals: { uid: string }[];
  dealSubmissionsAsAuthor: { status: string }[];
  dealSubmissionsAsVendor: { uid: string }[];
};

/** Vendor names of listed deals and open submissions that are linked to no team. */
type VendorNames = { listed: Set<string>; submitted: Set<string> };

/**
 * The "Add a deal" rule F2 (LAB-3598): a network team (live and not L0) that maintains a project and has neither listed
 * nor submitted a deal. It only reads: F2 is not an email of its own (LAB-3605), and the caller picks the leads.
 */
@Injectable()
export class AddDealEmailRunner {
  constructor(private readonly prisma: PrismaService) {}

  /** The given live teams, or every live team with a product (`ADD_DEAL_REQUIRES_PRODUCT`), by uid in name order. */
  async teams(teamUids: string[] | null): Promise<Map<string, AddDealTeam>> {
    const scope: Prisma.TeamWhereInput = teamUids
      ? { uid: { in: teamUids } }
      : ADD_DEAL_REQUIRES_PRODUCT
      ? { maintainingProjects: { some: LIVE_PROJECT_WHERE } }
      : {};
    const rows = await this.prisma.team.findMany({
      where: { ...LIVE_TEAM_WHERE, ...scope },
      select: {
        uid: true,
        name: true,
        shortDescription: true,
        accessLevel: true,
        maintainingProjects: { where: LIVE_PROJECT_WHERE, select: { uid: true }, take: 1 },
        vendorDeals: { where: LISTED_DEAL_WHERE, select: { uid: true }, take: 1 },
        dealSubmissionsAsAuthor: { where: AUTHOR_SUBMISSION_WHERE, select: { status: true } },
        dealSubmissionsAsVendor: { where: OPEN_SUBMISSION_WHERE, select: { uid: true }, take: 1 },
      },
      orderBy: { name: 'asc' },
    });
    const names = await this.unlinkedVendorNames();
    return new Map(
      rows.map((row) => [
        row.uid,
        { uid: row.uid, name: row.name, shortDescription: row.shortDescription, failed: failedCheck(row, names) },
      ])
    );
  }

  /** Compared in code: Prisma cannot trim a column, and there are few of these rows. */
  private async unlinkedVendorNames(): Promise<VendorNames> {
    const [deals, submissions] = await Promise.all([
      this.prisma.deal.findMany({
        where: { ...LISTED_DEAL_WHERE, ...UNLINKED_VENDOR_WHERE },
        select: { vendorName: true },
      }),
      this.prisma.dealSubmission.findMany({
        where: { ...OPEN_SUBMISSION_WHERE, ...UNLINKED_VENDOR_WHERE },
        select: { vendorName: true },
      }),
    ]);
    return {
      listed: new Set(deals.map((deal) => vendorNameKey(deal.vendorName))),
      submitted: new Set(submissions.map((submission) => vendorNameKey(submission.vendorName))),
    };
  }
}

/** The first check a live team fails, in report order; null when the rule applies to it. */
function failedCheck(team: TeamRow, names: VendorNames): AddDealRunTeamStatus | null {
  const name = vendorNameKey(team.name);
  const submissions = team.dealSubmissionsAsAuthor.map((submission) => submission.status);
  if (isTeamHiddenFromPublic(team.accessLevel)) return 'not-network-team';
  if (ADD_DEAL_REQUIRES_PRODUCT && !team.maintainingProjects.length) return 'no-product';
  if (team.vendorDeals.length || names.listed.has(name) || submissions.includes('APPROVED')) return 'deal-listed';
  if (submissions.includes('OPEN') || team.dealSubmissionsAsVendor.length || names.submitted.has(name)) {
    return 'deal-submitted';
  }
  return null;
}
