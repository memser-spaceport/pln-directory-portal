import { Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import {
  candidatesLaunchMemberWhere,
  candidatesLaunchReasons,
  candidatesLaunchRecipientWhere,
  candidatesLaunchRoleWhere,
  type CandidatesLaunchReason,
} from './candidates-launch-audience';

export type CandidatesLaunchMember = {
  uid: string;
  name: string;
  /** The selected teams that qualify them, by name. */
  teams: Array<{ uid: string; name: string; reasons: CandidatesLaunchReason[]; role: string | null }>;
};

/** The audience of the Candidates launch email (LAB-3728) and modal (LAB-3729); the rule is `candidatesLaunchMemberWhere`. */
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

  /** The whole audience, or only the given members of it, once per person and by name. */
  async list(now = new Date(), memberUids?: string[]): Promise<CandidatesLaunchMember[]> {
    const members = await this.prisma.member.findMany({
      where: { ...(memberUids ? { uid: { in: memberUids } } : {}), ...candidatesLaunchMemberWhere(now) },
      select: {
        uid: true,
        name: true,
        teamMemberRoles: {
          where: candidatesLaunchRoleWhere(now),
          select: { teamLead: true, role: true, team: { select: { uid: true, name: true } } },
        },
      },
      orderBy: [{ name: 'asc' }, { uid: 'asc' }],
    });
    return members.map((member) => ({
      uid: member.uid,
      name: member.name,
      teams: member.teamMemberRoles
        .map(({ teamLead, role, team }) => ({
          uid: team.uid,
          name: team.name,
          reasons: candidatesLaunchReasons({ teamLead, role }),
          role,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  }
}
