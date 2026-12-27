import { Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import {
  JOB_ASPIRANT_ASSIGNMENT_WHERE,
  candidatesLaunchMemberWhere,
  candidatesLaunchReasons,
  candidatesLaunchRecipientWhere,
  candidatesLaunchTeamRoleWhere,
  type CandidatesLaunchReason,
} from './candidates-launch-audience';
import { openRolesWhere } from './open-roles-where';

export type CandidatesLaunchMember = {
  uid: string;
  name: string;
  /** A Job Aspirant: listed, but gets neither the email nor the modal. */
  isJobAspirant: boolean;
  /** The selected teams that qualify them, by name. */
  teams: Array<{ uid: string; name: string; reasons: CandidatesLaunchReason[]; role: string | null }>;
};

/** The audience of the Candidates launch email (LAB-3728) and modal (LAB-3729); the rule is `candidatesLaunchRecipientWhere`. */
@Injectable()
export class CandidatesLaunchAudienceService {
  constructor(private readonly prisma: PrismaService) {}

  /** Does this member get the announcement? The one gate of the modal and of each email, right before it goes. */
  async includes(memberUid: string, now = new Date()): Promise<boolean> {
    const member = await this.prisma.member.findFirst({
      where: { uid: memberUid, ...candidatesLaunchRecipientWhere(now) },
      select: { uid: true },
    });
    return Boolean(member);
  }

  /**
   * The titles of these teams' own open roles (LAB-3738, LAB-3725), by the Candidates page's rule, newest first as there.
   * A team with none has no entry. One query.
   */
  async openRoleTitles(teamUids: string[]): Promise<Map<string, string[]>> {
    const titles = new Map<string, string[]>();
    if (teamUids.length === 0) return titles;
    const openings = await this.prisma.jobOpening.findMany({
      // A board-group role (MetaMask under Consensys) is its own group on the board, not the host team's role.
      where: { ...openRolesWhere(teamUids), boardGroup: null },
      select: { teamUid: true, roleTitle: true },
      orderBy: { publishedAt: 'desc' },
    });
    for (const { teamUid, roleTitle } of openings) {
      if (teamUid) titles.set(teamUid, [...(titles.get(teamUid) ?? []), roleTitle]);
    }
    return titles;
  }

  /** The dry-run list: the audience and the Job Aspirants it leaves out, or only the given members of it, each once, by name. */
  async list(now = new Date(), memberUids?: string[]): Promise<CandidatesLaunchMember[]> {
    const members = await this.prisma.member.findMany({
      where: { ...(memberUids ? { uid: { in: memberUids } } : {}), ...candidatesLaunchMemberWhere(now) },
      select: {
        uid: true,
        name: true,
        canViewCandidates: true,
        policyAssignmentsV2: { where: JOB_ASPIRANT_ASSIGNMENT_WHERE, select: { uid: true }, take: 1 },
        teamMemberRoles: {
          where: candidatesLaunchTeamRoleWhere(now),
          select: { teamLead: true, role: true, team: { select: { uid: true, name: true } } },
        },
      },
      orderBy: [{ name: 'asc' }, { uid: 'asc' }],
    });
    return members.map((member) => {
      const teams = member.teamMemberRoles
        .filter(({ teamLead }) => member.canViewCandidates || teamLead)
        .map(({ teamLead, role, team }) => ({
          uid: team.uid,
          name: team.name,
          reasons: candidatesLaunchReasons({ teamLead, role }),
          role,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { uid: member.uid, name: member.name, isJobAspirant: member.policyAssignmentsV2.length > 0, teams };
    });
  }
}
