import { Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import {
  JOB_ASPIRANT_ASSIGNMENT_WHERE,
  candidatesLaunchMemberWhere,
  candidatesLaunchReasons,
  candidatesLaunchRecipientWhere,
  candidatesLaunchRoleWhere,
  candidatesLaunchSends,
  type CandidatesLaunchReason,
} from './candidates-launch-audience';
import { openRolesWhere } from './open-roles-where';

export type CandidatesLaunchMember = {
  uid: string;
  name: string;
  /** Why the audience rule leaves them out (`job-aspirant` first); null for those who get the email and the modal. */
  leftOut: 'job-aspirant' | 'title-only' | null;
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

  /** Which of these teams have an open role of their own (LAB-3738), by the Candidates page's rule. One query. */
  async teamsWithOpenRoles(teamUids: string[]): Promise<Set<string>> {
    if (teamUids.length === 0) return new Set();
    const openings = await this.prisma.jobOpening.findMany({
      // A board-group role (MetaMask under Consensys) is its own group on the board, not the host team's role.
      where: { ...openRolesWhere(teamUids), boardGroup: null },
      select: { teamUid: true },
      distinct: ['teamUid'],
    });
    return new Set(openings.flatMap(({ teamUid }) => teamUid ?? []));
  }

  /** The dry-run list: the audience and the people it leaves out, or only the given members of it, each once, by name. */
  async list(now = new Date(), memberUids?: string[]): Promise<CandidatesLaunchMember[]> {
    const members = await this.prisma.member.findMany({
      where: { ...(memberUids ? { uid: { in: memberUids } } : {}), ...candidatesLaunchMemberWhere(now) },
      select: {
        uid: true,
        name: true,
        policyAssignmentsV2: { where: JOB_ASPIRANT_ASSIGNMENT_WHERE, select: { uid: true }, take: 1 },
        teamMemberRoles: {
          where: candidatesLaunchRoleWhere(now),
          select: { teamLead: true, role: true, team: { select: { uid: true, name: true } } },
        },
      },
      orderBy: [{ name: 'asc' }, { uid: 'asc' }],
    });
    return members.map((member) => {
      const teams = member.teamMemberRoles
        .map(({ teamLead, role, team }) => ({
          uid: team.uid,
          name: team.name,
          reasons: candidatesLaunchReasons({ teamLead, role }),
          role,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const sends = teams.some(({ reasons }) => candidatesLaunchSends(reasons));
      const leftOut = member.policyAssignmentsV2.length > 0 ? 'job-aspirant' : sends ? null : 'title-only';
      return { uid: member.uid, name: member.name, leftOut, teams };
    });
  }
}
