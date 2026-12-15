import { Injectable, Logger } from '@nestjs/common';
import type { OfficeHoursRunMemberStatus } from 'libs/contracts/src/schema/office-hours-email';
import { OFFICE_HOURS_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { isBlankProfileText } from '../member-viewers/member-viewers.logic';
import { MemberViewersService } from '../member-viewers/member-viewers.service';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { PrismaService } from '../shared/prisma.service';
import { currentTeamLeadRoleWhere, LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';
import { UID_CHUNK } from '../team-viewers/team-viewers.constants';
import { F4_MIN_VIEWERS } from './office-hours-email.constants';

export type OfficeHoursMember = {
  memberUid: string;
  memberName: string | null;
  status: OfficeHoursRunMemberStatus;
  /** Different signed-in members who viewed the profile in the window. */
  viewerCount: number;
};

export type OfficeHoursCandidate = {
  uid: string;
  name: string;
  deletedAt: Date | null;
  accessLevel: string | null;
  officeHours: string | null;
  memberApproval: { state: string } | null;
  /** Only current lead roles on live teams. */
  teamMemberRoles: { teamUid: string }[];
};

/**
 * The "Set up Office Hours" rule F4 (LAB-3596): a current team lead (the F1 rule) with no Office Hours, who can set them
 * up, and whose profile at least `F4_MIN_VIEWERS` different signed-in members viewed in the M1 window. It only reads: F4
 * is not an email of its own (LAB-3605).
 */
@Injectable()
export class OfficeHoursEmailRunner {
  private readonly logger = new Logger(OfficeHoursEmailRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly memberViewers: MemberViewersService,
    private readonly accessControl: AccessControlV2Service
  ) {}

  /** The given members, each once, or every member with enough viewers, with their status. */
  async eligibility(memberUids: string[] | null, now = new Date()): Promise<OfficeHoursMember[]> {
    const requested = memberUids ? [...new Set(memberUids)] : null;
    // One row per profile and viewer, so a member who came back on several days counts once.
    const viewerCounts = new Map<string, number>();
    for (const row of await this.memberViewers.viewerRows(requested, now)) {
      viewerCounts.set(row.profileUid, (viewerCounts.get(row.profileUid) ?? 0) + 1);
    }
    const enoughViewers = (uid: string) => (viewerCounts.get(uid) ?? 0) >= F4_MIN_VIEWERS;
    const uids = requested ?? [...viewerCounts.keys()].filter(enoughViewers);
    const members = await this.candidates(uids, now);

    const checked: OfficeHoursMember[] = [];
    for (const uid of uids) {
      const member = members.get(uid);
      checked.push({
        memberUid: uid,
        memberName: member?.name ?? null,
        status: await this.status(member, enoughViewers(uid)),
        viewerCount: viewerCounts.get(uid) ?? 0,
      });
    }
    return checked;
  }

  /** Whether the rule applies to a member (`ran`), else the first failing check, in this order. */
  async status(member: OfficeHoursCandidate | undefined, enoughViewers: boolean): Promise<OfficeHoursRunMemberStatus> {
    if (!member || member.deletedAt) return 'unknown-member';
    if (member.accessLevel === 'Rejected' || member.memberApproval?.state === 'REJECTED') return 'rejected';
    if (!member.teamMemberRoles.length) return 'not-team-lead';
    if (!isBlankProfileText(member.officeHours)) return 'has-office-hours';
    if (!enoughViewers) return 'too-few-viewers';
    if (!(await this.canSetUpOfficeHours(member.uid))) return 'no-office-hours-access';
    return 'ran';
  }

  /**
   * Whether the member's own profile lets them set up Office Hours: the frontend shows that section to an owner with
   * the effective `oh.supply.write` permission, and to directory admins. Without it the item's only action would fail.
   * A failed lookup is a no (logged).
   */
  private async canSetUpOfficeHours(memberUid: string): Promise<boolean> {
    try {
      const { allowed } = await this.accessControl.hasPermission(memberUid, OFFICE_HOURS_PERMISSIONS.SUPPLY_WRITE);
      if (allowed) return true;
      const admin = await this.prisma.member.findFirst({
        where: { uid: memberUid, ...directoryAdminMemberWhere() },
        select: { uid: true },
      });
      return admin !== null;
    } catch (error) {
      this.logger.warn(
        `F4 access check for member ${memberUid} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  }

  /** The candidates with what `status` needs, by uid. */
  async candidates(memberUids: string[], now: Date): Promise<Map<string, OfficeHoursCandidate>> {
    const byUid = new Map<string, OfficeHoursCandidate>();
    for (let i = 0; i < memberUids.length; i += UID_CHUNK) {
      const rows = await this.prisma.member.findMany({
        where: { uid: { in: memberUids.slice(i, i + UID_CHUNK) } },
        select: {
          uid: true,
          name: true,
          deletedAt: true,
          accessLevel: true,
          officeHours: true,
          memberApproval: { select: { state: true } },
          teamMemberRoles: {
            where: { ...currentTeamLeadRoleWhere(now), team: LIVE_TEAM_WHERE },
            select: { teamUid: true },
          },
        },
      });
      for (const row of rows) byUid.set(row.uid, row);
    }
    return byUid;
  }
}
